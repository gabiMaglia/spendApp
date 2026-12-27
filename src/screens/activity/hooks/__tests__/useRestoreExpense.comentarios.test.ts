import { renderHook } from '@testing-library/react-native';
import { useRestoreExpense } from '../useRestoreExpense';
import { useCommentStore } from '@/src/store/commentStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { mergeByIdLevels } from '@/src/store/mergeLevels';
import { syncedNow } from '@/src/utils/syncedClock';
import type { Expense, ExpenseComment, User } from '@/src/types/models';

/**
 * T-321 (EXP-7): restaurar un gasto trae de vuelta los comentarios que cayeron
 * CON él, no los que alguien había borrado antes.
 */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/utils/syncedClock', () => ({ syncedNow: jest.fn() }));
const reloj = syncedNow as jest.Mock;
const T0 = 1_790_000_000_000;

const gasto = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g1', description: 'Carne', amount: 20000, currency: 'ARS',
  paidById: 'ua', splitMode: 'equal',
  splits: [{ userId: 'ua', amount: 20000, isPaid: false }],
  category: 'food', date: 0, createdAt: 0,
  createdById: 'ua', updatedAt: 1, isDeleted: false, ...over,
} as Expense);

const comentario = (id: string, over: Partial<ExpenseComment> = {}): ExpenseComment => ({
  id, expenseId: 'e1', authorId: 'ua', text: id, createdAt: 1, updatedAt: 1, isDeleted: false, ...over,
});

const vivos = () => useCommentStore.getState().comments.filter(c => !c.isDeleted).map(c => c.id).sort();

/** Los dos pasos que hace el detalle del gasto al borrar, también en 1.0.7 y 1.0.9. */
function borrarComoElDetalle() {
  useExpenseStore.getState().updateExpense('e1', { isDeleted: true, deletedById: 'ua' });
  reloj.mockReturnValue(reloj() + 40);
  useCommentStore.getState().removeForExpense('e1');
}

function restaurar() {
  const { result } = renderHook(() => useRestoreExpense({ id: 'ua', name: 'ua' } as User));
  result.current('e1');
}

beforeEach(() => {
  reloj.mockReturnValue(T0);
  useGroupStore.setState({ groups: [{ id: 'g1', memberIds: ['ua', 'ub'], isDeleted: false } as never] });
  useExpenseStore.setState({ expenses: [gasto()] });
  useCommentStore.setState({
    comments: [comentario('a'), comentario('b'), comentario('c'), comentario('otro', { expenseId: 'e2' })],
    isLoading: false,
  });
});

it('vuelven los comentarios borrados junto con el gasto y no el borrado antes a propósito', () => {
  useCommentStore.getState().removeComment('c');
  reloj.mockReturnValue(T0 + 8_000);
  borrarComoElDetalle();
  expect(vivos()).toEqual(['otro']);

  reloj.mockReturnValue(T0 + 3_600_000);
  restaurar();

  expect(vivos()).toEqual(['a', 'b', 'otro']);
});

it('un teléfono que tiene las bajas (cualquier versión) converge a los comentarios vivos', () => {
  borrarComoElDetalle();
  const enElOtroTelefono = useCommentStore.getState().comments;

  reloj.mockReturnValue(T0 + 3_600_000);
  restaurar();
  const unidos = mergeByIdLevels('comment', enElOtroTelefono, useCommentStore.getState().comments, reloj());

  expect(unidos.filter(c => !c.isDeleted).map(c => c.id).sort()).toEqual(['a', 'b', 'c', 'otro']);
});

it('restaurar un gasto que no estaba borrado no revive comentarios', () => {
  useCommentStore.setState({ comments: [comentario('a', { isDeleted: true })] });

  restaurar();

  expect(vivos()).toEqual([]);
});

it('no revive un comentario de otro gasto borrado en el mismo instante', () => {
  borrarComoElDetalle();
  useCommentStore.getState().removeForExpense('e2');

  restaurar();

  expect(vivos()).toEqual(['a', 'b', 'c']);
});

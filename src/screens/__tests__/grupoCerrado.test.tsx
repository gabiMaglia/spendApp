import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { useAccionesDeGasto } from '@/src/screens/expenseDetail/hooks/useAccionesDeGasto';
import { useRestoreExpense } from '@/src/screens/activity/hooks/useRestoreExpense';
import { useAccionesDeRecurrente } from '@/src/screens/recurrentes/hooks/useAccionesDeRecurrente';
import { useGuardarSaldo } from '@/src/screens/settle/hooks/useGuardarSaldo';
import { useSaldoConAmigo } from '@/src/screens/settle/hooks/useSaldoConAmigo';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Expense, ExpenseComment, Group, Payment, RecurringExpense, User } from '@/src/types/models';

/** T-362: un grupo cerrado no acepta acciones del usuario; lo recibido sí se aplica. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), startRelay: jest.fn(), deviceId: () => 'dev', announceGroupToContacts: jest.fn(),
}));

const YO = { id: 'yo', name: 'Yo' } as User;
const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g1', name: 'Viaje', memberIds: ['yo', 'ana'], miembros: {}, currency: 'ARS',
  createdAt: 0, createdById: 'yo', updatedAt: 0, isDeleted: false, ...over,
});
const gasto = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g1', description: 'x', amount: 1000, currency: 'ARS', paidById: 'ana',
  splitMode: 'custom', splits: [{ userId: 'yo', amount: 1000, isPaid: false }], category: 'other',
  date: 0, createdAt: 0, createdById: 'ana', updatedAt: 0, isDeleted: false, ...over,
} as Expense);
const comentario = { id: 'c1', expenseId: 'e1', authorId: 'yo', text: 'a', createdAt: 1, updatedAt: 1, isDeleted: false } as ExpenseComment;
const pago = { id: 'p1', groupId: 'g1', fromUserId: 'yo', toUserId: 'ana', amount: 100, currency: 'ARS', date: 0, createdAt: 0, createdById: 'yo', updatedAt: 5, isDeleted: false } as Payment;
const plantilla = { id: 'r1', groupId: 'g1', description: 'Luz', createdById: 'yo', isActive: true, isDeleted: false, updatedAt: 0, rule: { startDate: Date.now() + 1e9 } } as unknown as RecurringExpense;

// A mano: por límite y sin traspaso es la excepción que sí se traspasa (T-369).
const archivar = () => act(() => { useArchiveStore.getState().setArchived('g1', true); });
const meSacan = () => act(() => { useGroupStore.setState({ groups: [grupo({ memberIds: ['ana'] })] }); });
const titulos = () => (Alert.alert as jest.Mock).mock.calls.map(c => c[0]);
const boton = (texto: string) => {
  const [, , botones] = (Alert.alert as jest.Mock).mock.calls.at(-1)!;
  return botones.find((b: { text: string }) => b.text === texto).onPress as () => void;
};

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  useAuthStore.setState({ currentUser: YO });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useGroupStore.setState({ groups: [grupo()] });
  useExpenseStore.setState({ expenses: [gasto()] });
  useCommentStore.setState({ comments: [comentario] });
  usePaymentStore.setState({ payments: [] });
  useRecurringStore.setState({ recurring: [plantilla] });
});
afterEach(() => { jest.restoreAllMocks(); });

const acciones = () => renderHook(() => useAccionesDeGasto({
  id: 'e1', expense: useExpenseStore.getState().expenses[0], currentUser: YO,
  addComment: useCommentStore.getState().addComment,
  removeComment: useCommentStore.getState().removeComment,
  removeCommentsForExpense: useCommentStore.getState().removeForExpense,
})).result;

describe.each([
  ['archivado', archivar, 'groups.archived_readonly_title'],
  ['del que me sacaron', meSacan, 'expense.group_unavailable_title'],
] as const)('grupo %s', (_n, cerrar, titulo) => {
  it('borrar gasto con la confirmación abierta no borra nada', () => {
    const a = acciones();
    act(() => { a.current.handleRequestDelete(); });
    const confirmar = boton('expense.delete_expense');
    cerrar();
    act(() => { confirmar(); });
    expect(useExpenseStore.getState().expenses[0]!.isDeleted).toBe(false);
    expect(useCommentStore.getState().comments[0]!.isDeleted).toBe(false);
    expect(titulos().at(-1)).toBe(titulo);
  });

  it('comentar y borrar un comentario no escriben', () => {
    cerrar();
    const a = acciones();
    let entro: boolean | undefined;
    act(() => { entro = a.current.handleAddComment('hola'); a.current.handleDeleteComment('c1'); });
    expect(entro).toBe(false);
    expect(useCommentStore.getState().comments).toEqual([comentario]);
    expect(titulos()).toEqual([titulo, titulo]);
  });

  it('«Restaurar» desde Actividad no restaura', () => {
    useExpenseStore.setState({ expenses: [gasto({ isDeleted: true })] });
    cerrar();
    const { result } = renderHook(() => useRestoreExpense(YO));
    let ok = true;
    act(() => { ok = result.current('e1'); });
    expect(ok).toBe(false);
    expect(useExpenseStore.getState().expenses[0]!.isDeleted).toBe(true);
    expect(titulos()).toEqual([titulo]);
  });

  it('registrar un pago no escribe, aunque la pantalla creyera que se puede', () => {
    cerrar();
    const addPayment = jest.fn();
    const { result } = renderHook(() => useGuardarSaldo({
      canSave: true, exceedsMax: false, currentUser: YO, modoTodo: false, acreedores: [], amount: 100,
      groupId: 'g1', fromId: 'yo', toId: 'ana', currency: 'ARS', date: new Date(), addPayment,
    }));
    act(() => { result.current.handleSave(); });
    expect(addPayment).not.toHaveBeenCalled();
    expect(titulos()).toEqual([titulo]);
  });

  it('reanudar un recurrente no escribe', () => {
    const pausada = { ...plantilla, isActive: false };
    useRecurringStore.setState({ recurring: [pausada] });
    const { result } = renderHook(() => useAccionesDeRecurrente());
    cerrar();
    act(() => { result.current.alternar(pausada); });
    expect(useRecurringStore.getState().recurring).toEqual([pausada]);
    expect(titulos()).toEqual([titulo]);
  });

  it('traspasar no crea otro grupo', () => {
    cerrar();
    const antes = useGroupStore.getState().groups;
    expect(() => traspasarGrupo(grupo(), 'saldo', 'yo')).toThrow();
    expect(useGroupStore.getState().groups).toEqual(antes);
  });
});

it('saldar con un amigo: se archiva con la confirmación abierta y no escribe', () => {
  const { result } = renderHook(() => useSaldoConAmigo('ana'));
  act(() => { result.current.confirmar(); });
  const confirmar = boton('settle.friend_confirm_ok');
  archivar();
  act(() => { confirmar(); });
  expect(usePaymentStore.getState().payments).toEqual([]);
});

it('un grupo ya traspasado no se vuelve a traspasar, aunque no esté archivado', () => {
  useGroupStore.setState({ groups: [grupo({ supersededByGroupId: 'g2' })] });
  expect(() => traspasarGrupo(grupo(), 'saldo', 'yo')).toThrow();
  expect(useGroupStore.getState().groups).toHaveLength(1);
});

describe('lo que no es acción del usuario se sigue aplicando en un archivado', () => {
  beforeEach(() => { archivar(); });

  it('lo que llega del buzón: gasto, pago, comentario y recurrente', () => {
    act(() => {
      useExpenseStore.getState().mergeExpenses([gasto({ id: 'e2' })]);
      usePaymentStore.getState().mergePayments([pago]);
      useCommentStore.getState().mergeComments([{ ...comentario, id: 'c2' }]);
      useRecurringStore.getState().mergeRecurring([{ ...plantilla, id: 'r2' }]);
    });
    expect(useExpenseStore.getState().expenses.map(e => e.id)).toContain('e2');
    expect(usePaymentStore.getState().payments.map(p => p.id)).toContain('p1');
    expect(useCommentStore.getState().comments.map(c => c.id)).toContain('c2');
    expect(useRecurringStore.getState().recurring.map(r => r.id)).toContain('r2');
  });

  it('salir del grupo', async () => {
    await act(async () => { await salirDelGrupo('g1', 'yo'); });
    expect(useGroupStore.getState().groups[0]?.memberIds).not.toContain('yo');
  });
});

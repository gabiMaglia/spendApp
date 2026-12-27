import { act, renderHook } from '@testing-library/react-native';
import { useGruposParaDeudas } from '@/src/store/gruposParaDeudas';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useTotalesDelGrupo } from '@/src/store/selectors';
import type { Expense, Group, User } from '@/src/types/models';

/**
 * T-375: `quedoAtras` y `cuotaHeredada` leen motivos de archivo y plantillas
 * que las cuentas memorizadas no tenían entre sus dependencias. La lista de
 * grupos con la que se calculan cambia cuando cambia cualquiera de los tres.
 */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const grupo = { id: 'g1', memberIds: [], isDeleted: false } as unknown as Group;

beforeEach(() => {
  useGroupStore.setState({ groups: [grupo] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useRecurringStore.setState({ recurring: [] });
});

it('cambia con el motivo de archivo y con las plantillas, y sólo entonces', () => {
  const { result, rerender } = renderHook(() => useGruposParaDeudas());
  const primera = result.current;
  rerender(undefined);
  expect(result.current).toBe(primera);
  expect(result.current).toEqual([grupo]);

  act(() => { useArchiveStore.getState().setArchived('g1', true, 'limit'); });
  const segunda = result.current;
  expect(segunda).not.toBe(primera);

  act(() => { useRecurringStore.setState({ recurring: [{ id: 't' }] as never }); });
  expect(result.current).not.toBe(segunda);
});

it('el grupo que quedó atrás deja de contar apenas se sabe el motivo, sin que cambie ningún dato', () => {
  const g = (id: string, memberIds: string[], extra: object = {}) =>
    ({ id, name: id, memberIds, currency: 'ARS', createdAt: 0, updatedAt: 0, isDeleted: false, ...extra }) as unknown as Group;
  useAuthStore.setState({ currentUser: { id: 'ana' } as User });
  useGroupStore.setState({ groups: [g('viejo', ['ana', 'beto'], { supersededByGroupId: 'nuevo' }), g('nuevo', ['beto'])] });
  useExpenseStore.setState({ expenses: [{
    id: 'e', groupId: 'viejo', description: 'x', amount: 1000, currency: 'ARS', paidById: 'ana', date: 1, createdAt: 1, updatedAt: 1,
    isDeleted: false, splits: [{ userId: 'ana', amount: 500 }, { userId: 'beto', amount: 500 }],
  } as unknown as Expense] });
  const { result } = renderHook(() => useTotalesDelGrupo('viejo', 'ana'));
  expect(result.current[0]?.owedToYou).toBe(500);

  act(() => { useArchiveStore.getState().setArchived('viejo', true, 'limit'); });
  expect(result.current[0]?.owedToYou).toBe(0);
});

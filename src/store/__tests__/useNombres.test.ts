import { act, renderHook } from '@testing-library/react-native';
import i18n from '@/src/i18n';
import { useActivityFeed, useNombres } from '@/src/store/selectors';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupsList } from '@/src/screens/groups/hooks/useGroupsList';
import type { Expense, Group, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const beto = (over: Partial<User> = {}) =>
  ({ id: 'beto', name: 'Beto', createdAt: 0, updatedAt: 0, isDeleted: false, ...over }) as User;

beforeEach(() => {
  useUserStore.setState({ users: [beto()] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

// Las filas memoizadas reciben esta función: si cambia de más, se repinta toda la lista (T-320).
it('la función de nombres cambia cuando cambia un par id-nombre, y sólo entonces', () => {
  const { result } = renderHook(() => useNombres());
  const primera = result.current;
  act(() => { useUserStore.setState({ users: [beto({ updatedAt: 9, email: 'b@x.y' })] }); });
  expect(result.current).toBe(primera);
  act(() => { useUserStore.setState({ users: [beto({ name: 'Roberto' })] }); });
  expect(result.current).not.toBe(primera);
  expect(result.current('beto')).toBe('Roberto');
  const segunda = result.current;
  act(() => { useUserStore.setState({ users: [beto({ name: 'Roberto', deletedAt: 5 })] }); });
  expect(result.current).not.toBe(segunda);
  const tercera = result.current;
  act(() => { useUserStore.setState({ users: [] }); });
  expect(result.current).not.toBe(tercera);
});

it('un archivado que pasa a ser por traspaso ya no ofrece desarchivar', () => {
  useArchiveStore.getState().setArchived('g1', true);
  const { result } = renderHook(() => useGroupsList());
  expect(result.current.canUnarchive('g1')).toBe(true);
  const antes = result.current.canUnarchive;
  act(() => { useArchiveStore.getState().setArchived('g1', true, 'limit'); });
  expect(result.current.canUnarchive).not.toBe(antes);
  expect(result.current.canUnarchive('g1')).toBe(false);
});

it('cambiar de idioma cambia la función: «Usuario» y «Tú» se vuelven a calcular', () => {
  const { result, rerender } = renderHook(() => useNombres());
  const antes = result.current;
  const idioma = i18n.language;
  i18n.language = 'en';
  rerender(undefined);
  const despues = result.current;
  i18n.language = idioma;
  expect(despues).not.toBe(antes);
});

it('renombrar rehace el feed de actividad con el nombre nuevo (quién restauró)', () => {
  const g = { id: 'g1', name: 'Viaje', memberIds: ['beto'], createdAt: 0, updatedAt: 0, isDeleted: false } as unknown as Group;
  const e = {
    id: 'e1', groupId: 'g1', description: 'Asado', amount: 100, currency: 'ARS', paidById: 'beto',
    splits: [], date: 1, createdAt: 1, updatedAt: 2, isDeleted: false, restoredById: 'beto',
  } as unknown as Expense;
  useGroupStore.setState({ groups: [g] });
  useExpenseStore.setState({ expenses: [e] });
  const restaurador = () => {
    const ev = result.current.find(a => a.kind === 'expense_restored');
    return ev?.kind === 'expense_restored' ? ev.restoredByName : undefined;
  };
  const { result } = renderHook(() => useActivityFeed('beto'));
  expect(restaurador()).toBe('Beto');
  act(() => { useUserStore.setState({ users: [beto({ name: 'Roberto' })] }); });
  expect(restaurador()).toBe('Roberto');
});

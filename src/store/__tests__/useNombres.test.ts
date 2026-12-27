import { act, renderHook } from '@testing-library/react-native';
import { useNombres } from '@/src/store/selectors';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupsList } from '@/src/screens/groups/hooks/useGroupsList';
import type { User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const beto = (over: Partial<User> = {}) =>
  ({ id: 'beto', name: 'Beto', createdAt: 0, updatedAt: 0, isDeleted: false, ...over }) as User;

beforeEach(() => {
  useUserStore.setState({ users: [beto()] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

// Las filas memoizadas reciben esta función: si cambia de más, se repinta toda la lista (T-320).
it('la función de nombres cambia cuando cambia un nombre mostrado, y sólo entonces', () => {
  const { result } = renderHook(() => useNombres());
  const primera = result.current;
  expect(primera('beto')).toBe('Beto');
  expect(primera('caro')).toBe('Usuario');
  act(() => { useUserStore.setState({ users: [beto({ updatedAt: 9, email: 'b@x.y' })] }); });
  act(() => { useUserStore.setState({ users: [beto(), beto({ id: 'ajeno', name: 'Otro' })] }); });
  expect(result.current).toBe(primera);
  act(() => { useUserStore.setState({ users: [beto({ name: 'Roberto' })] }); });
  expect(result.current).not.toBe(primera);
  expect(result.current('beto')).toBe('Roberto');
  const segunda = result.current;
  // El perfil que llega tarde y la cuenta borrada también son un cambio de nombre.
  act(() => { useUserStore.setState({ users: [beto({ name: 'Roberto' }), beto({ id: 'caro', name: 'Caro' })] }); });
  expect(result.current).not.toBe(segunda);
  const tercera = result.current;
  act(() => { useUserStore.setState({ users: [beto({ name: 'Roberto', deletedAt: 5 })] }); });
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

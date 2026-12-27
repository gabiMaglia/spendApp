/**
 * T-352 (O-13): un invitado que tuvo cuenta en el servidor y perdió la sesión
 * antes de borrar se entera de que quedó sin borrar, igual que el resto.
 */
import { deleteAccount, resumePendingDeletion } from '../deleteAccount';
import { readJournal, writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { anotarAltaDeInvitado } from '@/src/sync/sesion/relaySessionStorage';
import { ensureRelaySession } from '@/src/sync/sesion/relaySession';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

let mockSesion: unknown = null;
// El borrado pide el cliente a `relayClient` y la sesión, a `relay`.
const mockCliente = { auth: { getSession: async () => ({ data: { session: mockSesion }, error: null }) } };
jest.mock('@/src/sync/adaptadores/supabase/relayClient', () => ({
  ...jest.requireActual('@/src/sync/adaptadores/supabase/relayClient'),
  isRelayConfigured: () => true,
  getRelayClient: () => mockCliente,
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  getRelayClient: () => mockCliente,
  deleteMyEnvelopes: jest.fn(async () => ({ ok: false, reason: 'network' })),
  deleteMyAccount: jest.fn(async () => ({ ok: true })),
}));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => {}) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  olvidarCursor: jest.fn(), stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(), schedulePublish: jest.fn(),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({ darDeBajaPush: jest.fn(async () => {}) }));
jest.mock('../deleteTopics', () => ({ topicsDeLaCuenta: jest.fn(async () => []) }));

const INV: User = {
  id: 'inv-1', name: 'Invitado', email: '', authProvider: 'guest', createdAt: 1, updatedAt: 1, isDeleted: false,
};

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  clearJournal();
  useAuthStore.setState({ currentUser: INV });
  useUserStore.setState({ users: [INV] });
});

async function borrarYVencer() {
  await deleteAccount({ timeoutMs: 200 });
  writeJournal({ ...readJournal()!, startedAt: Date.now() - 8 * 24 * 60 * 60_000 });
  return resumePendingDeletion();
}

it.each([
  ['dio de alta la sesión', () => anotarAltaDeInvitado(INV.id)],
  ['ya tenía la sesión de antes de que se anotara el alta', async () => {
    mockSesion = { user: { id: 'srv', is_anonymous: true } };
    await ensureRelaySession();
    mockSesion = null;
  }],
])('invitado que %s: al abandonar se avisa', async (_n, preparar) => {
  await preparar();
  expect((await borrarYVencer())?.aviso).toBe('abandonado');
});

it('invitado que nunca tuvo cuenta en el servidor: se cierra sin aviso', async () => {
  expect((await borrarYVencer())?.aviso).toBeUndefined();
  expect(readJournal()).toBeNull();
});

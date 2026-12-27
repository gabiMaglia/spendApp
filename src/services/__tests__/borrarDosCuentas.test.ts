/**
 * T-352: dos cuentas del mismo teléfono borrándose, y lo que queda pendiente
 * de una mientras la otra sigue usando la app.
 */
import { deleteAccount, resumePendingDeletion } from '../deleteAccount';
import { readJournal, writeJournal, clearJournal, hayCuentaPendienteEnServidor, type DeleteJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { ensureIdentity, ensureOwnerPledge } from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

let mockRed = true;
const mockPurgados: string[] = [];
const mockDestruir = jest.fn();
jest.mock('@/src/store/identityStore', () => ({
  ...jest.requireActual('@/src/store/identityStore'),
  destruirIdentidadDelAparato: () => mockDestruir(),
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  getRelayClient: () => null,
  isRelayConfigured: () => false,
  deleteMyEnvelopes: jest.fn(async (t: string) => {
    if (!mockRed) return { ok: false, reason: 'network' };
    mockPurgados.push(t);
    return { ok: true, deleted: 1 };
  }),
  deleteMyAccount: jest.fn(async () => (mockRed ? { ok: true } : { ok: false, reason: 'network' })),
}));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => {}) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  olvidarCursor: jest.fn(), stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(), schedulePublish: jest.fn(),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({ darDeBajaPush: jest.fn(async () => {}) }));
let mockTopics: string[] = [];
jest.mock('../deleteTopics', () => ({ topicsDeLaCuenta: jest.fn(async () => mockTopics) }));

const cuenta = (id: string): User => ({
  id, name: id, email: `${id}@x.com`, authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
});
const auth = createSecureStorage('auth');

function entrar(id: string): void {
  useAuthStore.setState({ currentUser: cuenta(id) });
  useUserStore.setState({ users: [cuenta(id)] });
}

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  clearJournal();
  mockRed = true;
  mockPurgados.length = 0;
  mockDestruir.mockClear();
  auth.set('acct::known', JSON.stringify(['u1', 'u2'].map(id => ({ accountId: id, label: id }))));
  ensureIdentity();
  ensureOwnerPledge();
});

const borrar = async (id: string, topics: string[]) => {
  entrar(id);
  mockTopics = topics;
  return deleteAccount({ timeoutMs: 200 });
};

describe('un diario por cuenta', () => {
  it('borrar la segunda no pisa lo pendiente de la primera, y las dos terminan', async () => {
    mockRed = false;
    await borrar('u1', ['t_de_u1']);
    await borrar('u2', ['t_de_u2']);
    expect(readJournal('u1')?.pendientes).toEqual(['t_de_u1']);
    expect(readJournal('u2')?.pendientes).toEqual(['t_de_u2']);

    mockRed = true;
    await resumePendingDeletion();

    expect(mockPurgados.sort()).toEqual(['t_de_u1', 't_de_u2']);
    expect(readJournal()).toBeNull();
    // La última dejó la identidad en pie por lo que faltaba de la primera.
    expect(mockDestruir).toHaveBeenCalled();
  });

  it('con un topic de otra cuenta sin purgar, la identidad del teléfono no se destruye', async () => {
    mockRed = false;
    await borrar('u1', ['t_de_u1']);
    mockRed = true;
    const r = await borrar('u2', []);
    expect(r.prendaDestruida).toBe(false);
    expect(mockDestruir).not.toHaveBeenCalled();
  });

  it('un diario guardado con el formato anterior se sigue leyendo y se termina', async () => {
    auth.set('acct::delete_pending', JSON.stringify(
      { accountId: 'u1', pendientes: ['t_viejo'], purgados: 0, ultimaCuenta: false, startedAt: Date.now() } satisfies DeleteJournal,
    ));
    await borrar('u2', ['t_de_u2']);
    expect(readJournal()).not.toBeNull();
    useAuthStore.setState({ currentUser: null });
    await resumePendingDeletion();
    expect(mockPurgados).toContain('t_viejo');
    expect(readJournal()).toBeNull();
    expect(auth.getString('acct::delete_pending')).toBeUndefined();
  });

  it('una cuenta del servidor pendiente en cualquiera de los diarios cuenta', () => {
    const base = { pendientes: [], purgados: 0, ultimaCuenta: false, startedAt: 1 };
    writeJournal({ ...base, accountId: 'u1', cuentaEnServidor: 'abandonada' });
    writeJournal({ ...base, accountId: 'u2', cuentaEnServidor: 'pendiente' });
    expect(hayCuentaPendienteEnServidor()).toBe(true);
  });
});

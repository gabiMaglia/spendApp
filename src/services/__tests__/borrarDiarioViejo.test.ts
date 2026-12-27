/**
 * T-389 (ACT-F2): un borrado cortado en 1.0.7 o 1.0.9 antes de llegar al
 * servidor deja un diario sin `cuentaEnServidor`. No está resuelto: esas
 * versiones lo anotan `'pendiente'` ANTES de llamar a `delete_my_account`.
 */
import { resumePendingDeletion } from '../deleteAccount';
import { readJournal, clearJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { idEstable } from '@/src/utils/accountIdentity';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

let mockSesion: unknown = null;
let mockErrorDeSesion: unknown = null;
const mockCliente = {
  auth: { getSession: async () => ({ data: { session: mockSesion }, error: mockErrorDeSesion }) },
};
jest.mock('@/src/sync/adaptadores/supabase/relayClient', () => ({
  ...jest.requireActual('@/src/sync/adaptadores/supabase/relayClient'),
  isRelayConfigured: () => true,
  getRelayClient: () => mockCliente,
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  getRelayClient: () => mockCliente,
  deleteMyEnvelopes: jest.fn(async () => ({ ok: true, deleted: 1 })),
  deleteMyAccount: jest.fn(async () => ({ ok: true })),
}));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => {}) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  olvidarCursor: jest.fn(), stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(), schedulePublish: jest.fn(),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({ darDeBajaPush: jest.fn(async () => {}) }));

const relay = jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  deleteMyAccount: jest.Mock; deleteMyEnvelopes: jest.Mock;
};

// Ids de cuenta como los arma la app (T-188a): tienen forma de UUID.
const YO = idEstable('google:109345678901234567890');
const OTRA = idEstable('google:998877665544332211000');
const INVITADO = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';

const perfil = (id: string, over: Partial<User> = {}): User => ({
  id, name: 'Ana', email: '', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false, ...over,
});

/** Como lo escriben 1.0.7 (ba88e71f) y 1.0.9: un objeto suelto, con estos campos. */
function diarioViejo(accountId: string, over: Record<string, unknown> = {}): void {
  createSecureStorage('auth').set('acct::delete_pending', JSON.stringify({
    accountId, pendientes: ['t_grupo'], purgados: 0, ultimaCuenta: true, startedAt: Date.now() - 60_000, ...over,
  }));
}

/** La sesión que dejó el login de `cuenta`, con su marcador de dueño. */
function sesionDe(cuenta: string): void {
  mockSesion = { user: { id: `srv-${cuenta}` } };
  createSecureStorage('sbauth').set('cuenta_dueno_de_sesion', JSON.stringify({ cuenta, sesion: `srv-${cuenta}` }));
}

/** Cortado antes del barrido: el perfil sigue ahí, ya anonimizado. */
function cortadoConLaCuentaAdentro(): void {
  useAuthStore.setState({ currentUser: perfil(YO, { name: 'Cuenta borrada', deletedAt: 5 }) });
}

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  clearJournal();
  mockSesion = null;
  mockErrorDeSesion = null;
  useAuthStore.setState({ currentUser: null });
  useUserStore.setState({ users: [] });
  relay.deleteMyAccount.mockReset().mockResolvedValue({ ok: true });
  relay.deleteMyEnvelopes.mockReset().mockResolvedValue({ ok: true, deleted: 1 });
});

describe.each([
  ['cortado publicando o purgando', {}],
  ['1.0.9 cortado en la baja del push, con el buzón ya purgado', { pendientes: [], purgados: 1 }],
])('diario viejo %s', (_caso, forma) => {
  it.each([
    ['ya fuera de la app', () => {}],
    ['con la cuenta todavía adentro', cortadoConLaCuentaAdentro],
  ])('con su sesión (%s): borra la cuenta del servidor, sin avisos', async (_n, estado) => {
    diarioViejo(YO, forma);
    estado();
    sesionDe(YO);

    const r = await resumePendingDeletion();

    expect(relay.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(r?.aviso).toBeUndefined();
    expect(r?.pendiente).toBe(false);
    expect(readJournal()).toBeNull();
    expect(useAuthStore.getState().currentUser).toBeNull();
  });

  it.each([
    ['sin sesión', () => {}],
    ['con la sesión de otra persona', () => sesionDe(OTRA)],
    ['con otra persona adentro', () => { useAuthStore.setState({ currentUser: perfil(OTRA) }); sesionDe(OTRA); }],
  ])('%s: no borra nada en el servidor y avisa una vez que la cuenta sigue', async (_n, estado) => {
    diarioViejo(YO, forma);
    estado();

    const r = await resumePendingDeletion();

    expect(relay.deleteMyAccount).not.toHaveBeenCalled();
    expect(r?.aviso).toBe('abandonado');
    expect(await resumePendingDeletion()).toBeNull();
  });
});

it('sin poder saber de quién es la sesión: espera, y la borra cuando puede', async () => {
  diarioViejo(YO);
  sesionDe(YO);
  mockErrorDeSesion = { message: 'sin red' };

  const primero = await resumePendingDeletion();

  expect(relay.deleteMyAccount).not.toHaveBeenCalled();
  expect(primero?.pendiente).toBe(true);
  expect(readJournal()?.cuentaEnServidor).toBe('pendiente');

  mockErrorDeSesion = null;
  await resumePendingDeletion();
  expect(relay.deleteMyAccount).toHaveBeenCalledTimes(1);
  expect(readJournal()).toBeNull();
});

it('el buzón no responde: la cuenta se borra recién cuando se pudo purgar', async () => {
  diarioViejo(YO);
  sesionDe(YO);
  relay.deleteMyEnvelopes.mockResolvedValueOnce({ ok: false, reason: 'network' });

  await resumePendingDeletion();
  expect(relay.deleteMyAccount).not.toHaveBeenCalled();

  await resumePendingDeletion();
  expect(relay.deleteMyAccount).toHaveBeenCalledTimes(1);
});

it('volvió a entrar con la misma cuenta: se cancela, no se le borra', async () => {
  diarioViejo(YO);
  useAuthStore.setState({ currentUser: perfil(YO) });
  sesionDe(YO);

  const r = await resumePendingDeletion();

  expect(r?.aviso).toBe('cancelado');
  expect(relay.deleteMyAccount).not.toHaveBeenCalled();
});

// La forma del id no dice quién era: ante la duda se avisa (el texto es condicional).
it.each([
  ['Google', YO],
  ['Apple', idEstable('apple:001122.0f9e8d7c6b5a.1234')],
  ['anterior a T-188a (uuidv4)', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'],
  ['un invitado, que no se puede distinguir', INVITADO],
])('cuenta de %s sin sesión: se avisa', async (_n, id) => {
  diarioViejo(id);

  const r = await resumePendingDeletion();

  expect(relay.deleteMyAccount).not.toHaveBeenCalled();
  expect(r?.aviso).toBe('abandonado');
  expect(readJournal()).toBeNull();
});

it('invitado con su sesión anónima: se borra esa', async () => {
  diarioViejo(INVITADO);
  mockSesion = { user: { id: 'srv-anon', is_anonymous: true, user_metadata: { app_id: INVITADO } } };

  const r = await resumePendingDeletion();

  expect(relay.deleteMyAccount).toHaveBeenCalledTimes(1);
  expect(r?.aviso).toBeUndefined();
  expect(readJournal()).toBeNull();
});

describe('respuesta de delete_my_account', () => {
  it('el usuario ya no existe: es éxito', async () => {
    diarioViejo(YO);
    sesionDe(YO);
    relay.deleteMyAccount.mockResolvedValue({
      ok: false, reason: 'network', detail: 'User from sub claim in JWT does not exist',
    });

    const r = await resumePendingDeletion();

    expect(r?.aviso).toBeUndefined();
    expect(readJournal()).toBeNull();
  });

  it('la que no existe es la función: sigue pendiente', async () => {
    diarioViejo(YO);
    sesionDe(YO);
    relay.deleteMyAccount.mockResolvedValue({
      ok: false, reason: 'network', detail: 'function public.delete_my_account() does not exist',
    });

    await resumePendingDeletion();

    expect(readJournal()?.cuentaEnServidor).toBe('pendiente');
  });
});

it('un diario de la versión nueva con la sesión de otra persona sigue esperando su plazo', async () => {
  diarioViejo(YO, { cuentaEnServidor: 'pendiente', preparado: true, salio: true });
  sesionDe(OTRA);

  const r = await resumePendingDeletion();

  expect(r?.aviso).toBeUndefined();
  expect(readJournal()?.cuentaEnServidor).toBe('pendiente');
});

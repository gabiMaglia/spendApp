/**
 * T-352: dos cuentas del mismo teléfono en el mismo grupo. Borrar la segunda
 * purga el topic con la prenda del aparato y se lleva el último aviso de la
 * primera, así que el suyo lo tiene que volver a decir.
 */
import { deleteAccount, resumePendingDeletion } from '../deleteAccount';
import { purgarCuentasBorradas } from '../cuentasBorradas';
import { readJournal, writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { guardar } from '../deleteAccountRed';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore, groupKeyBytes } from '@/src/store/groupKeyStore';
import { openEnvelope } from '@/src/sync/nucleo/envelopeCrypto';
import { verifyEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { ensureIdentity, ensureOwnerPledge } from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  getRelayClient: () => null,
  isRelayConfigured: () => false,
  deleteMyEnvelopes: jest.fn(async () => ({ ok: false, reason: 'network' })),
  deleteMyAccount: jest.fn(async () => ({ ok: false, reason: 'network' })),
}));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => {}) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  olvidarCursor: jest.fn(), stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(), schedulePublish: jest.fn(),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({ darDeBajaPush: jest.fn(async () => {}) }));

const G = '11111111-1111-4111-8111-111111111111';
const cuenta = (id: string): User => ({
  id, name: `Nombre ${id}`, email: `${id}@x.com`, authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
});
const auth = createSecureStorage('auth');
let clave: any;

/** La cuenta `id` adentro, con el grupo y su clave en los stores. */
function entrar(id: string): void {
  useAuthStore.getState().setUser(cuenta(id));
  useUserStore.setState({ users: [cuenta(id)] });
  useGroupStore.setState({ groups: [{
    id: G, name: 'g', currency: 'USD', memberIds: ['u1', 'u2'],
    miembros: { u1: { at: 1, estado: 'in' }, u2: { at: 1, estado: 'in' } },
    createdById: 'u1', createdAt: 1, updatedAt: 1, isDeleted: false,
  }] as never });
  useGroupKeyStore.setState({ keys: [clave] });
}

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  clearJournal();
  useGroupKeyStore.setState({ keys: [] });
  useAuthStore.setState({ currentUser: cuenta('u0') });
  useGroupKeyStore.getState().ensureKey(G);
  clave = useGroupKeyStore.getState().getKey(G);
  auth.clearAll();
  ensureIdentity();
  ensureOwnerPledge();
});

/** Los perfiles que lleva el último aviso de quien está borrando. */
function perfilesDelAviso(id: string): User[] {
  return Object.values(readJournal(id)!.finales!).flat()
    .flatMap(s => JSON.parse(openEnvelope(groupKeyBytes(G) ?? Buffer.from(clave.key, 'hex'), verifyEnvelope(s)!.sealed)!).users ?? []);
}
const borrar = () => deleteAccount({ nombreAnonimo: 'Cuenta borrada', timeoutMs: 200 });
const conocidas = (...ids: string[]) => auth.set('acct::known', JSON.stringify(ids.map(id => ({ accountId: id, label: id }))));

it('el aviso de la segunda vuelve a dar de baja a la primera', async () => {
  entrar('u1'); entrar('u2'); entrar('u1');
  await borrar();
  entrar('u2');
  await borrar();
  const avisados = perfilesDelAviso('u2');
  expect(avisados.map(u => u.id).sort()).toEqual(['u1', 'u2']);
  for (const u of avisados) expect(u).toMatchObject({ name: 'Cuenta borrada', email: '', avatar: null });
});

it('si la primera volvió a entrar, no se la da de baja', async () => {
  entrar('u1'); entrar('u2'); entrar('u1');
  await borrar();
  entrar('u1');
  entrar('u2');
  await borrar();
  expect(perfilesDelAviso('u2').map(u => u.id)).toEqual(['u2']);
});

it('borrando la única cuenta no se guarda rastro de ella', async () => {
  conocidas('u1');
  entrar('u1');
  await borrar();
  expect(auth.getString('acct::borradas')).toBeUndefined();
});

it('lo que se recuerda no es el id', async () => {
  entrar('u1'); entrar('u2'); entrar('u1');
  await borrar();
  expect(auth.getString('acct::borradas')).toBeDefined();
  expect(auth.getString('acct::borradas')).not.toContain('u1');
});

describe('la huella de la cuenta borrada (O-2, O-4)', () => {
  const huella = () => auth.getString('acct::borradas');
  const vieja = () => auth.set('acct::borradas', JSON.stringify([{ d: 'x', at: Date.now() - 31 * 24 * 60 * 60_000 }]));

  it('a los 30 días se borra de verdad', () => {
    conocidas('u2');
    vieja();
    purgarCuentasBorradas();
    expect(huella()).toBeUndefined();
  });

  it('sin otra cuenta ni invitado que la necesite, no queda', async () => {
    entrar('u1'); entrar('u2'); entrar('u1');
    await borrar();
    expect(huella()).toBeDefined();
    entrar('u2');
    await borrar();
    expect(huella()).toBeUndefined();
  });

  it('con un invitado en el teléfono se conserva', async () => {
    entrar('u1');
    auth.set('guest_pending', 'inv');
    await borrar();
    expect(huella()).toBeDefined();
  });

  it('cancelado el borrado porque volvió a entrar, se la olvida', async () => {
    entrar('u1'); entrar('u2'); entrar('u1');
    await borrar();
    entrar('u1');
    await resumePendingDeletion();
    await new Promise(r => setTimeout(r, 20));
    expect(huella() ?? '[]').toBe('[]');
  });
});

it('la corrida en vuelo no pisa que otro borrado le dejó la prenda (O-5)', () => {
  const base = { accountId: 'u1', pendientes: ['t'], purgados: 0, startedAt: 1, ultimaCuenta: false };
  writeJournal({ ...base, ultimaCuenta: true });
  const enVuelo = { ...base };
  guardar(enVuelo);
  expect(readJournal('u1')!.ultimaCuenta).toBe(true);
  expect(enVuelo.ultimaCuenta).toBe(true);
});

it('una huella fechada en el futuro no se conserva (O-7)', () => {
  conocidas('u2');
  auth.set('acct::borradas', JSON.stringify([{ d: 'x', at: Date.now() + 40 * 24 * 60 * 60_000 }]));
  purgarCuentasBorradas();
  expect(auth.getString('acct::borradas')).toBeUndefined();
});

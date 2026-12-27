/**
 * T-359: borrar la cuenta se lleva del teléfono lo de las identidades enlazadas
 * a ELLA (el invitado sobre todo), y de ninguna otra.
 */
import { deleteAccount, resumePendingDeletion } from '../deleteAccount';
import { writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { ensureIdentity, ensureOwnerPledge } from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';
import type { User } from '@/src/types/models';

jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  getRelayClient: () => null,
  isRelayConfigured: () => false,
  deleteMyEnvelopes: jest.fn(async () => ({ ok: true, deleted: 0 })),
  deleteMyAccount: jest.fn(async () => ({ ok: true })),
}));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => {}) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  olvidarCursor: jest.fn(), stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(), schedulePublish: jest.fn(),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({ darDeBajaPush: jest.fn(async () => {}) }));
jest.mock('../deleteTopics', () => ({ topicsDeLaCuenta: jest.fn(async () => []) }));

const YO: User = {
  id: 'u1', name: 'Gabriel', email: 'g@x.com', authProvider: 'google',
  createdAt: 1, updatedAt: 1, isDeleted: false,
};
const auth = createSecureStorage('auth');
const alias = (cuenta: string, ids: string[]) => auth.set(`alias_v1::u:${cuenta}`, JSON.stringify(ids));

/** Datos y secretos repartidos como los deja la app, en el scope de `id`. */
function sembrar(id: string): void {
  createSecureStorage('groupkeys').set(`data_v1::u:${id}`, '[{"groupId":"G","key":"aa","epoch":1}]');
  createSecureStorage('groupkeys').set(`cursor::v2::topico::u:${id}`, '7');
  createSecureStorage('users').set(`contact_secret_v1::u:${id}`, 'secreto');
  createSecureStorage('expenses').set(`data_v1::u:${id}`, '[]');
  createSecureStorage('expenses').set(`data_v1.corrupto::u:${id}`, '{roto');
  createSecureStorage('personal').set(`entries_v1::u:${id}`, '[]');
  auth.set(`profile::u:${id}`, JSON.stringify({ ...YO, id }));
  createStorage('settings').set(`notif_expenses::u:${id}`, true);
  createStorage('tier').set(`expense_count_${id}_2026-12-26`, 2);
}

function quedaDe(id: string): string[] {
  const claves = [...SECURE_IDS.map(b => createSecureStorage(b)), createStorage('settings'), createStorage('tier')]
    .flatMap(s => s.getAllKeys());
  return claves.filter(k => k.endsWith(`::u:${id}`) || k.startsWith(`expense_count_${id}_`));
}

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  createStorage('settings').clearAll();
  createStorage('tier').clearAll();
  clearJournal();
  useAuthStore.setState({ currentUser: YO });
  useUserStore.setState({ users: [YO] });
  auth.set('acct::known', JSON.stringify([{ accountId: 'u1', label: 'u1' }]));
  ensureIdentity();
  ensureOwnerPledge();
});

const borrar = () => deleteAccount({ timeoutMs: 200 });

it('del invitado enlazado no queda ni una clave', async () => {
  alias('u1', ['inv-mio']);
  sembrar('inv-mio');
  auth.set('acct::merged_scopes', JSON.stringify([{ scope: 'inv-mio', at: 1 }]));

  await borrar();

  expect(quedaDe('inv-mio')).toEqual([]);
  expect(quedaDe('u1')).toEqual([]);
  expect(auth.getString('acct::merged_scopes')).toBe('[]');
});

it('no toca al invitado sin enlazar, al de otra cuenta ni al que otra cuenta también tiene', async () => {
  alias('u1', ['inv-mio', 'inv-de-los-dos']);
  alias('u2', ['inv-de-u2', 'inv-de-los-dos']);
  for (const id of ['inv-mio', 'inv-suelto', 'inv-de-u2', 'inv-de-los-dos']) sembrar(id);
  auth.set('guest_pending', 'inv-suelto');

  await borrar();

  expect(quedaDe('inv-mio')).toEqual([]);
  for (const id of ['inv-suelto', 'inv-de-u2', 'inv-de-los-dos']) expect(quedaDe(id)).toHaveLength(9);
  expect(auth.getString('guest_pending')).toBe('inv-suelto');
});

it('una identidad que sigue siendo cuenta propia en el índice no se toca', async () => {
  alias('u1', ['u9']);
  auth.set('acct::p:u9', 'u9');
  sembrar('u9');
  await borrar();
  expect(quedaDe('u9')).toHaveLength(9);
});

it('la otra cuenta de proveedor ya fundida tampoco deja datos ni retiene la identidad del teléfono', async () => {
  alias('u1', ['apple:1']);
  auth.set('acct::p:apple:1', 'u1');
  auth.set('acct::known', JSON.stringify([{ accountId: 'u1', label: 'u1' }, { accountId: 'apple:1', label: 'a' }]));
  sembrar('apple:1');

  const r = await borrar();

  expect(quedaDe('apple:1')).toEqual([]);
  expect(r.prendaDestruida).toBe(true);
});

const diario = { accountId: 'u1', pendientes: [], purgados: 0, ultimaCuenta: false, startedAt: Date.now(), preparado: true };

it('si la app murió a mitad del barrido, al reanudar se lleva al invitado', async () => {
  sembrar('inv-mio');   // los alias ya se habían ido con el scope de la cuenta
  useAuthStore.setState({ currentUser: null });
  writeJournal({ ...diario, enlazadas: ['inv-mio'] });
  await resumePendingDeletion();
  expect(quedaDe('inv-mio')).toEqual([]);
});

it('cancelado porque la cuenta volvió a entrar: el invitado queda entero', async () => {
  alias('u1', ['inv-mio']);
  sembrar('inv-mio');
  writeJournal({ ...diario, enlazadas: ['inv-mio'] });
  expect((await resumePendingDeletion())?.aviso).toBe('cancelado');
  expect(quedaDe('inv-mio')).toHaveLength(9);
});

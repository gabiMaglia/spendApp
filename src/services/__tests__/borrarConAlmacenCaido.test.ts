/**
 * T-372: con un bucket caído se lee vacío sin estarlo. Borrar así dejaría datos
 * en el teléfono y diría «hecho».
 */
import { deleteAccount } from '../deleteAccount';
import { respaldoDeInvitadoAdoptable } from '../adoptarRespaldoDeInvitado';
import { readJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { bootstrapSecureStorage, createSecureStorage, __resetSecureStorage } from '@/src/utils/secureStorage';
import { __resetEncryptionKeyCache } from '@/src/utils/encryptionKey';
import { discos, fallas } from '@/src/test-utils/mmkvDeMentira';
import type { User } from '@/src/types/models';

jest.mock('@/src/utils/createStorage', () => ({
  ...jest.requireActual('@/src/utils/createStorage'),
  loadMMKVClass: () => require('@/src/test-utils/mmkvDeMentira').MockMMKV,
}));
jest.mock('@/src/utils/encryptionKey', () => ({
  ...jest.requireActual('@/src/utils/encryptionKey'),
  getOrCreateEncryptionKey: async () => 'k',
  leerClaveExistente: async () => 'k',
  leerClaveV1: async () => null,
  borrarClaveV1: async () => {},
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(), schedulePublish: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(),
}));

const YO: User = {
  id: 'u1', name: 'G', email: 'g@x.com', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
};
const GASTOS = '[{"id":"g1"}]';

async function arrancar(roto = ''): Promise<void> {
  fallas.bucket = roto;
  __resetSecureStorage();
  __resetEncryptionKeyCache();
  await bootstrapSecureStorage();
}

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  discos.clear();
  await arrancar();
  await arrancar();   // el primero es el arranque en limpio
  createSecureStorage('expenses').set('data_v1::u:u1', GASTOS);
  createSecureStorage('personal').set('entries_v1::u:u1', '[]');
});

it('no empieza, lo dice, y no deja nada a medias', async () => {
  await arrancar('expenses');
  useAuthStore.setState({ currentUser: YO });

  const r = await deleteAccount({ timeoutMs: 200 });

  expect(r).toMatchObject({ ok: false, aviso: 'sin_almacen', pendiente: false });
  expect(useAuthStore.getState().currentUser?.id).toBe('u1');
  expect(readJournal()).toBeNull();
  await arrancar();
  expect(createSecureStorage('expenses').getString('data_v1::u:u1')).toBe(GASTOS);
  expect(createSecureStorage('personal').getString('entries_v1::u:u1')).toBe('[]');
});

it('restaurar no ofrece adoptar: descartar al invitado borraría a ciegas', async () => {
  const dueno = { ...YO, id: 'inv', authProvider: 'guest' as const };
  const respaldo = { ownerId: 'inv', users: [dueno] } as never;
  useAuthStore.setState({ currentUser: { ...dueno, id: 'otro' } });
  expect(respaldoDeInvitadoAdoptable(respaldo)).not.toBeNull();
  await arrancar('groups');
  useAuthStore.setState({ currentUser: { ...dueno, id: 'otro' } });
  expect(respaldoDeInvitadoAdoptable(respaldo)).toBeNull();
});

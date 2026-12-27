/**
 * T-368: restaurar al invitado que ya se había sumado lo saca de la purga de
 * 30 días del enlace.
 */
import { Alert } from 'react-native';
import { purgeMergedScopes } from '@/src/store/accountLink';
import { useAuthStore, recordGuestAccount } from '@/src/store/authStore';
import { rehydrateForActiveUser } from '@/src/store/session';
import { usePersonalStore } from '@/src/store/personalStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { buildBackup } from '@/src/services/backup';
import { respaldoDeInvitadoAdoptable, adoptarRespaldoDeInvitado } from '@/src/services/adoptarRespaldoDeInvitado';
import { ofrecerFusionDeInvitado } from '@/src/screens/auth/cuentaDeLogin';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

jest.mock('@/src/screens/auth/directorio', () => ({ probarOtroProveedor: async () => false }));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => {}) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  startRelay: jest.fn(async () => {}), stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(),
  reiniciarSyncPorCambioDeCuenta: jest.fn(), schedulePublish: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

const CUENTA: User = {
  id: 'u1', name: 'G', email: 'g@x.com', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
};
const auth = createSecureStorage('auth');
const EN_UN_MES = () => Date.now() + 31 * 24 * 60 * 60_000;
const movimientos = () => createSecureStorage('personal').getString('entries_v1::u:inv');

const entrar = (u: User) => { useAuthStore.getState().setUser(u); rehydrateForActiveUser(); };
function comoInvitado(id: string): void {
  entrar({ ...CUENTA, id, name: 'Invitado', email: '', authProvider: 'guest' });
  recordGuestAccount(id);
}
function conGoogle(sumar: boolean): void {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation((_t, _b, b) => { b?.[sumar ? 1 : 0]?.onPress?.(); });
  useAuthStore.getState().signOut();
  entrar(CUENTA);
  ofrecerFusionDeInvitado(((k: string) => k) as never, CUENTA.id, CUENTA.name);
  alerta.mockRestore();
}

/** Invitado con un movimiento, respaldo, y sumado a la cuenta. */
function sumado() {
  comoInvitado('inv');
  usePersonalStore.getState().addEntry({
    id: 'm1', amount: 1, currency: 'ARS', description: 'antes', date: 1, type: 'expense',
    createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  const respaldo = buildBackup();
  conGoogle(true);
  flushScopedWrites();
  useAuthStore.getState().signOut();
  return respaldo;
}

beforeEach(() => {
  flushScopedWrites();
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
});

it('el que quedó sumado se purga a los 30 días', () => {
  sumado();
  entrar(CUENTA);
  expect(purgeMergedScopes(EN_UN_MES())).toEqual(['inv']);
  expect(movimientos()).toBeUndefined();
});

it('restaurado y con «No sumar», la purga no se lo lleva', () => {
  const respaldo = sumado();
  comoInvitado('inv-nuevo');
  adoptarRespaldoDeInvitado(respaldo, respaldoDeInvitadoAdoptable(respaldo)!);
  rehydrateForActiveUser();
  flushScopedWrites();
  conGoogle(false);

  expect(auth.getString('acct::merged_scopes')).toBe('[]');
  expect(purgeMergedScopes(EN_UN_MES())).toEqual([]);
  expect(movimientos()).toContain('antes');
});

it('restaurado antes de este arreglo (sigue anotado): tampoco se purga', () => {
  sumado();
  auth.set('guest_pending', 'inv');
  entrar(CUENTA);
  expect(purgeMergedScopes(EN_UN_MES())).toEqual([]);
  expect(movimientos()).toContain('antes');
});

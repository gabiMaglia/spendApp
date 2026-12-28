/** T-413: al tocar «Seguir como…» se vuelve a mirar si todavía corresponde. */
import { renderHook, act } from '@testing-library/react-native';
import { Alert, type AlertButton } from 'react-native';

import * as secureStorage from '@/src/utils/secureStorage';
import { useRespaldo } from '../useRespaldo';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { savePeer } from '@/src/sync/contactos/contactPeers';
import { barrerScope } from '@/src/store/accountLink';
import type { BackupFile } from '@/src/services/backup';
import type { User } from '@/src/types/models';

let mockArchivo = '';
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///x.hushsplit' }] })),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation(() => ({ text: async () => mockArchivo })),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({ schedulePublish: jest.fn(), anunciarMiTarjeta: jest.fn() }));

const DUENO: User = {
  id: 'invitado-viejo', updatedAt: 1, isDeleted: false, name: 'Gabi', email: '',
  authProvider: 'guest', createdAt: 0,
};
const SESION: User = { ...DUENO, id: 'invitado-nuevo', name: 'Invitado' };
const vivo = { updatedAt: 1, isDeleted: false, createdAt: 1 };

const respaldo: BackupFile = {
  format: 'splitp2p-backup', version: 3, exportedAt: 1, groups: [], expenses: [], payments: [],
  users: [DUENO], personalEntries: [],
  personalBudget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false }, ownerId: DUENO.id,
};

let alerta: jest.SpyInstance;
const avisos = () => alerta.mock.calls as [string, string?, AlertButton[]?][];

beforeEach(() => {
  jest.restoreAllMocks();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  barrerScope(SESION.id);
  useGroupStore.setState({ groups: [] });
  useExpenseStore.setState({ expenses: [] });
  usePaymentStore.setState({ payments: [] });
  useAuthStore.setState({ currentUser: SESION });
  mockArchivo = JSON.stringify(respaldo);
});

async function abrirElAviso() {
  const h = renderHook(() => useRespaldo());
  await act(async () => { await h.result.current.handleImport(); });
  expect(avisos().at(-1)![0]).toBe('backup.guest_title');
}
const confirmar = () => act(() => { avisos()[0]![2]![1]!.onPress!(); });
const quien = () => useAuthStore.getState().currentUser?.id;

it('sin cambios adopta', async () => {
  await abrirElAviso();
  confirmar();
  expect(quien()).toBe(DUENO.id);
});

it.each([
  ['llegó un grupo', () => useGroupStore.setState({ groups: [{ ...vivo, id: 'g', name: 'g' } as never] })],
  ['llegó un gasto', () => useExpenseStore.setState({ expenses: [{ ...vivo, id: 'e' } as never] })],
  ['llegó un contacto', () => savePeer('u9', { secret: 's'.repeat(64), name: 'Nuevo' } as never)],
])('si %s con el aviso abierto, no adopta ni importa y lo dice', async (_c, cambia) => {
  await abrirElAviso();
  act(() => { cambia(); });
  const antes = [useGroupStore.getState().groups, useExpenseStore.getState().expenses];
  confirmar();
  expect(quien()).toBe(SESION.id);
  expect([useGroupStore.getState().groups, useExpenseStore.getState().expenses]).toEqual(antes);
  expect(avisos().at(-1)!.slice(0, 2)).toEqual(['backup.import_error_title', 'backup.guest_changed']);
});

it.each([
  ['se cerró la sesión', null],
  ['entró otro invitado vacío', { ...SESION, id: 'invitado-otro' }],
])('si %s con el aviso abierto, no adopta', async (_c, otra) => {
  await abrirElAviso();
  act(() => { useAuthStore.setState({ currentUser: otra }); });
  confirmar();
  expect(quien()).toBe(otra?.id);
  expect(avisos().at(-1)![1]).toBe('backup.guest_changed');
});

it('si el almacén cayó con el aviso abierto, no adopta y avisa que no se puede leer', async () => {
  await abrirElAviso();
  jest.spyOn(secureStorage, 'almacenDegradado').mockReturnValue(true);
  confirmar();
  expect(quien()).toBe(SESION.id);
  expect(avisos().at(-1)!.slice(0, 2)).toEqual(['backup.import_error_title', 'backup.sin_almacen']);
});

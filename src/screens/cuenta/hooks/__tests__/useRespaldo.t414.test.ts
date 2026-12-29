/** T-414: importar un respaldo propio o ajeno vuelve a mirar al confirmar. */
import { renderHook, act } from '@testing-library/react-native';
import { Alert, type AlertButton } from 'react-native';

import * as secureStorage from '@/src/utils/secureStorage';
import { useRespaldo } from '../useRespaldo';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePersonalStore } from '@/src/store/personalStore';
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

const usuario = (id: string): User =>
  ({ id, name: id, email: '', authProvider: 'google', isDeleted: false, createdAt: 0, updatedAt: 1 });
const YO = usuario('u1');
const OTRA = usuario('u2');

const respaldo = (ownerId: string): BackupFile => ({
  format: 'splitp2p-backup', version: 3, exportedAt: 1, groups: [{ id: 'g', isDeleted: false, updatedAt: 1, miembros: {}, memberIds: [] } as never], expenses: [], payments: [],
  users: [usuario(ownerId)], personalEntries: [],
  personalBudget: { currency: 'ARS', monthlyAmount: 500, includeOwedToMe: false }, ownerId,
});

let alerta: jest.SpyInstance;
const avisos = () => alerta.mock.calls as [string, string?, AlertButton[]?][];
const titulos = () => avisos().map(a => a[0]);
const confirmar = () => act(() => { avisos().at(-1)![2]!.at(-1)!.onPress!(); });
const importado = () => useGroupStore.getState().groups.length > 0;
const cambiarDeCuenta = (u: User | null) => act(() => { useAuthStore.setState({ currentUser: u }); });
const caerElAlmacen = () => jest.spyOn(secureStorage, 'almacenDegradado').mockReturnValue(true);

beforeEach(() => {
  jest.restoreAllMocks();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  useAuthStore.setState({ currentUser: YO });
  useGroupStore.setState({ groups: [] });
  usePersonalStore.setState({ entries: [], budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
});

async function abrir(ownerId: string) {
  mockArchivo = JSON.stringify(respaldo(ownerId));
  const h = renderHook(() => useRespaldo());
  await act(async () => { await h.result.current.handleImport(); });
}

const CAMBIO = ['backup.import_error_title', 'backup.guest_changed'];
const CAIDO = ['backup.import_error_title', 'backup.sin_almacen'];
const ultimo = () => avisos().at(-1)!.slice(0, 2);

describe('respaldo propio', () => {
  it('sin cambios importa', async () => {
    await abrir('u1');
    confirmar();
    expect(importado()).toBe(true);
  });

  it('lo que llega con el aviso abierto no lo frena: el texto ya anuncia que se reemplaza', async () => {
    await abrir('u1');
    act(() => { usePersonalStore.setState({ entries: [{ id: 'n', isDeleted: false } as never] }); });
    confirmar();
    expect(importado()).toBe(true);
  });

  it.each([['otra cuenta', OTRA], ['ninguna', null]])('si queda %s, no importa nada y lo dice', async (_c, u) => {
    await abrir('u1');
    cambiarDeCuenta(u);
    confirmar();
    expect(importado()).toBe(false);
    expect(ultimo()).toEqual(CAMBIO);
  });

  it('si cayó el almacén, no importa nada y lo dice', async () => {
    await abrir('u1');
    caerElAlmacen();
    confirmar();
    expect(importado()).toBe(false);
    expect(ultimo()).toEqual(CAIDO);
  });
});

describe('respaldo ajeno', () => {
  it('sin cambios pasa por los dos avisos e importa', async () => {
    await abrir('u3');
    confirmar();
    confirmar();
    expect(titulos().slice(0, 2)).toEqual(['backup.foreign_title', 'backup.import_confirm_title']);
    expect(importado()).toBe(true);
  });

  it.each([
    ['cambió la cuenta', () => cambiarDeCuenta(OTRA), CAMBIO],
    ['la cuenta pasó a ser la dueña del archivo', () => cambiarDeCuenta(usuario('u3')), CAMBIO],
    ['cayó el almacén', caerElAlmacen, CAIDO],
  ])('en el primer aviso, si %s, no sigue', async (_c, cambia, mensaje) => {
    await abrir('u3');
    cambia();
    confirmar();
    expect(titulos()).not.toContain('backup.import_confirm_title');
    expect(ultimo()).toEqual(mensaje);
  });

  it.each([
    ['cambió la cuenta', () => cambiarDeCuenta(OTRA), CAMBIO],
    ['cayó el almacén', caerElAlmacen, CAIDO],
  ])('en el segundo aviso, si %s, no importa', async (_c, cambia, mensaje) => {
    await abrir('u3');
    confirmar();
    cambia();
    confirmar();
    expect(importado()).toBe(false);
    expect(ultimo()).toEqual(mensaje);
  });
});

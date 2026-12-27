/**
 * T-367: lo que dejan en la caché el selector, la cámara y el compartir no
 * puede quedar legible cuando ya no hace falta.
 */
import { Alert } from 'react-native';
import { renderHook, act } from '@testing-library/react-native';
import { limpiarCacheDeArchivos } from '../cacheDeArchivos';
import { compartirArchivoTemporal } from '../compartirArchivoTemporal';
import { deleteAccount } from '../deleteAccount';
import { useRespaldo } from '@/src/screens/cuenta/hooks/useRespaldo';
import { clearJournal } from '@/src/store/deleteJournal';
import { useAuthStore } from '@/src/store/authStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import { disco, CACHE } from '@/src/test-utils/archivosDeMentira';

jest.mock('expo-file-system', () => require('@/src/test-utils/archivosDeMentira').modulo);
const COPIA = 'file:///app/Library/Caches/DocumentPicker/copia.hushsplit';
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({
    canceled: false, assets: [{ uri: 'file:///app/Library/Caches/DocumentPicker/copia.hushsplit' }],
  })),
}));
let mockMientrasSeComparte: () => void = () => {};
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => { mockMientrasSeComparte(); }),
}));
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

const poner = (ruta: string) => disco.set(`${CACHE}/${ruta}`, 'x');
const esta = (ruta: string) => disco.has(`${CACHE}/${ruta}`);
const gastoConRecibo = (cuenta: string, ruta: string) => createSecureStorage('expenses')
  .set(`data_v1::u:${cuenta}`, JSON.stringify([{ receiptImageUri: `${CACHE}/${ruta}` }]));

beforeEach(() => {
  disco.clear();
  mockMientrasSeComparte = () => {};
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  clearJournal();
  limpiarCacheDeArchivos();   // un arranque previo: deja las marcas
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

describe('la copia del respaldo que deja el selector', () => {
  it.each([
    ['si no se puede leer el contenido', 'no es un respaldo'],
    ['si no es de este formato', '{}'],
  ])('se borra apenas se lee, %s', async (_n, contenido) => {
    disco.set(COPIA, contenido);
    const { result } = renderHook(() => useRespaldo());
    await act(async () => { await result.current.handleImport(); });
    expect(disco.has(COPIA)).toBe(false);
  });

  it('las que quedaron de versiones anteriores se van al limpiar, y la del iOS en tmp', () => {
    poner('DocumentPicker/vieja.hushsplit');
    poner('DocumentPicker/otra.json');
    disco.set('file:///app/tmp/com.app-Inbox/vieja.hushsplit', 'x');
    limpiarCacheDeArchivos();
    expect([...disco.keys()]).toEqual([]);
  });
});

describe('recibos', () => {
  it('queda lo que algún gasto de alguna cuenta usa; lo demás se va', () => {
    poner('DocumentPicker/usado.pdf');
    poner('ImagePicker/usada.jpg');
    poner('ImagePicker/descartada.jpg');
    poner('ImageManipulator/avatar.jpg');
    gastoConRecibo('u1', 'DocumentPicker/usado.pdf');
    gastoConRecibo('u2', 'ImagePicker/usada.jpg');
    limpiarCacheDeArchivos();
    expect(esta('DocumentPicker/usado.pdf')).toBe(true);
    expect(esta('ImagePicker/usada.jpg')).toBe(true);
    expect(esta('ImagePicker/descartada.jpg')).toBe(false);
    expect(esta('ImageManipulator/avatar.jpg')).toBe(false);
  });

  it('borrar la cuenta se lleva sus recibos y deja los de otra cuenta del teléfono', async () => {
    useAuthStore.getState().setUser({
      id: 'u1', name: 'G', email: 'g@x.com', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
    });
    createSecureStorage('auth').set('acct::known', JSON.stringify([{ accountId: 'u1', label: 'a' }, { accountId: 'u2', label: 'b' }]));
    poner('ImagePicker/mia.jpg');
    poner('ImagePicker/ajena.jpg');
    gastoConRecibo('u1', 'ImagePicker/mia.jpg');
    gastoConRecibo('u2', 'ImagePicker/ajena.jpg');

    await deleteAccount({ timeoutMs: 200 });

    expect(esta('ImagePicker/mia.jpg')).toBe(false);
    expect(esta('ImagePicker/ajena.jpg')).toBe(true);
  });
});

describe('archivos que se comparten', () => {
  it('los que quedaron se borran; el que se está compartiendo, no', async () => {
    poner('hushsplit-backup-2026-01-01.hushsplit');
    poner('hushsplit-gastos-2026-01-01.csv');
    poner('hushsplit-diagnostico-20260101-1200.json');
    poner('otra-cosa.json');
    let durante = false;
    mockMientrasSeComparte = () => {
      limpiarCacheDeArchivos();
      durante = esta('hushsplit-personal-2026-12-26.csv');
    };
    await compartirArchivoTemporal('hushsplit-personal-2026-12-26.csv', 'a,b', 'CSV');
    expect(durante).toBe(true);
    expect([...disco.keys()]).toEqual([`${CACHE}/otra-cosa.json`]);
  });
});

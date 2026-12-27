/**
 * T-367 · B-1: con el almacenamiento caído o ilegible no se borra nada. El
 * recibo es la única copia.
 */
import { limpiarCacheDeArchivos } from '../cacheDeArchivos';
import { resumePendingDeletion } from '../deleteAccount';
import { purgeMergedScopes, mergeAccounts, barrerScope } from '@/src/store/accountLink';
import { writeJournal, readJournal } from '@/src/store/deleteJournal';
import {
  bootstrapSecureStorage, createSecureStorage, almacenDegradado, __resetSecureStorage,
} from '@/src/utils/secureStorage';
import { __resetEncryptionKeyCache } from '@/src/utils/encryptionKey';
import { disco, CACHE } from '@/src/test-utils/archivosDeMentira';

jest.mock('expo-file-system', () => require('@/src/test-utils/archivosDeMentira').modulo);

jest.mock('@/src/sync/motor/relayEngine', () => ({
  stopRelay: jest.fn(), cancelPendingPublishes: jest.fn(), schedulePublish: jest.fn(),
}));

const mockDiscos = new Map<string, Map<string, string | boolean | number>>();
let mockBucketRoto = '';
let mockLlaveroCaido = false;
class MockMMKV {
  private m: Map<string, string | boolean | number>;
  constructor({ id }: { id: string }) {
    if (id === mockBucketRoto) throw new Error('bucket roto');
    if (!mockDiscos.has(id)) mockDiscos.set(id, new Map());
    this.m = mockDiscos.get(id)!;
  }
  set(k: string, v: string | boolean | number) { this.m.set(k, v); }
  getString(k: string) { const v = this.m.get(k); return typeof v === 'string' ? v : undefined; }
  getBoolean(k: string) { const v = this.m.get(k); return typeof v === 'boolean' ? v : undefined; }
  getNumber(k: string) { const v = this.m.get(k); return typeof v === 'number' ? v : undefined; }
  delete(k: string) { this.m.delete(k); }
  contains(k: string) { return this.m.has(k); }
  getAllKeys() { return [...this.m.keys()]; }
  clearAll() { this.m.clear(); }
  recrypt() {}
}
jest.mock('@/src/utils/createStorage', () => ({
  ...jest.requireActual('@/src/utils/createStorage'),
  loadMMKVClass: () => MockMMKV,
}));
jest.mock('@/src/utils/encryptionKey', () => ({
  ...jest.requireActual('@/src/utils/encryptionKey'),
  getOrCreateEncryptionKey: async () => { if (mockLlaveroCaido) throw new Error('llavero'); return 'k'; },
  leerClaveExistente: async () => { if (mockLlaveroCaido) throw new Error('llavero'); return 'k'; },
  leerClaveV1: async () => null,
  borrarClaveV1: async () => {},
}));

const RECIBO = `${CACHE}/ImagePicker/recibo.jpg`;
const HUERFANO = `${CACHE}/ImagePicker/descartada.jpg`;
const gastos = () => createSecureStorage('expenses');

async function arrancar(): Promise<void> {
  __resetSecureStorage();
  __resetEncryptionKeyCache();
  await bootstrapSecureStorage();
  limpiarCacheDeArchivos();
}

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockDiscos.clear();
  mockBucketRoto = '';
  mockLlaveroCaido = false;
  disco.clear();
  await arrancar();
  createSecureStorage('auth').set('acct::known', JSON.stringify([{ accountId: 'u1', label: 'u1' }]));
  gastos().set('data_v1::u:u1', JSON.stringify([{ receiptImageUri: RECIBO }]));
  disco.set(RECIBO, 'x');
  disco.set(HUERFANO, 'x');
});

it('arranque sano: se va sólo lo que nadie nombra', async () => {
  await arrancar();
  expect(almacenDegradado()).toBe(false);
  expect([...disco.keys()]).toEqual([RECIBO]);
});

it.each([
  ['el llavero caído', () => { mockLlaveroCaido = true; }],
  ['sólo el bucket de gastos caído', () => { mockBucketRoto = 'expenses'; }],
])('con %s no se borra nada', async (_n, romper) => {
  romper();
  await arrancar();
  expect(almacenDegradado()).toBe(true);
  expect(disco.has(RECIBO)).toBe(true);
  expect(disco.has(HUERFANO)).toBe(true);
});

it.each([
  ['JSON roto', () => gastos().set('data_v1::u:u1', '[{"recei')],
  ['forma inesperada', () => gastos().set('data_v1::u:u1', '{"a":1}')],
  ['un registro que no es objeto', () => gastos().set('data_v1::u:u1', '[1]')],
  ['un dato que no es texto', () => gastos().set('data_v1::u:u1', true)],
  ['un respaldo de blob corrupto', () => { gastos().set('data_v1::u:u1', '[]'); gastos().set('data_v1.corrupto::u:u1', '[{"recei'); }],
  ['el índice de cuentas ilegible', () => createSecureStorage('auth').set('acct::known', '[{')],
])('con %s el recibo sigue en el arranque siguiente', async (_n, romper) => {
  romper();
  await arrancar();
  expect(disco.has(RECIBO)).toBe(true);
  expect(disco.has(HUERFANO)).toBe(true);
});

describe('los otros borrados sin vuelta atrás', () => {
  it('la purga de fusiones no olvida un scope que no pudo barrer', async () => {
    createSecureStorage('auth').set('acct::merged_scopes', JSON.stringify([{ scope: 'viejo', at: 1 }]));
    mockBucketRoto = 'expenses';
    await arrancar();
    expect(purgeMergedScopes()).toEqual([]);
    expect(createSecureStorage('auth').getString('acct::merged_scopes')).toContain('viejo');
  });

  it('un borrado de cuenta a medias espera al almacén entero', async () => {
    writeJournal({ accountId: 'u1', pendientes: ['t'], purgados: 0, ultimaCuenta: false, startedAt: 1 });
    mockBucketRoto = 'expenses';
    await arrancar();
    expect(await resumePendingDeletion()).toMatchObject({ aviso: 'sin_almacen' });
    expect(readJournal('u1')!.salio).toBeUndefined();
  });
});

/** MMKV descartó el archivo dañado: abre bien y vacío. */
const descartar = (id: string) => mockDiscos.get(id)!.clear();
const queda = () => { expect(disco.has(RECIBO)).toBe(true); expect(disco.has(HUERFANO)).toBe(true); };

it('el primer arranque sano sólo deja la marca; el siguiente ya limpia', async () => {
  mockDiscos.clear();
  await arrancar();
  queda();
  await arrancar();
  expect(disco.has(HUERFANO)).toBe(false);
});

it('una cuenta que sólo usa finanzas personales no frena la limpieza', async () => {
  gastos().delete('data_v1::u:u1');
  disco.delete(RECIBO);
  await arrancar();
  expect(disco.has(HUERFANO)).toBe(false);
});

it.each(['expenses', 'auth'])('vaciado el bucket %s, no se limpia en ningún arranque posterior', async id => {
  descartar(id);
  await arrancar();
  queda();
  // El buzón repone gastos, sin las rutas locales: no prueba nada.
  gastos().set('data_v1::u:u1', JSON.stringify([{ id: 'g1' }]));
  await arrancar();
  await arrancar();
  queda();
});

it('en un teléfono sólo con invitado, vaciado el bucket de gastos tampoco', async () => {
  createSecureStorage('auth').delete('acct::known');
  descartar('expenses');
  await arrancar();
  await arrancar();
  queda();
});

it('las marcas sobreviven a fusionar, purgar y borrar una cuenta, y no son de nadie', async () => {
  createSecureStorage('auth').set('acct::merged_scopes', JSON.stringify([{ scope: 'viejo', at: 1 }]));
  mergeAccounts('u1', 'u2');
  expect(purgeMergedScopes()).toEqual(['viejo']);
  barrerScope('u1');
  barrerScope('u2');
  createSecureStorage('auth').delete('acct::known');
  disco.delete(RECIBO);
  await arrancar();
  expect(disco.has(HUERFANO)).toBe(false);
  expect(gastos().getAllKeys().filter(k => k.includes('::u:'))).toEqual([]);
});

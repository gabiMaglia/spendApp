/**
 * MMKV en memoria para arrancar el almacén cifrado de verdad y tirarle un
 * bucket. Uso: `jest.mock('@/src/utils/createStorage', () => ({ ...jest.requireActual(...),
 * loadMMKVClass: () => require('@/src/test-utils/mmkvDeMentira').MockMMKV }));`
 */
type Valor = string | boolean | number;
export const discos = new Map<string, Map<string, Valor>>();
export const fallas = { bucket: '' };

export class MockMMKV {
  private m: Map<string, Valor>;
  constructor({ id }: { id: string }) {
    if (id === fallas.bucket) throw new Error('bucket roto');
    if (!discos.has(id)) discos.set(id, new Map());
    this.m = discos.get(id)!;
  }
  set(k: string, v: Valor) { this.m.set(k, v); }
  getString(k: string) { const v = this.m.get(k); return typeof v === 'string' ? v : undefined; }
  getBoolean(k: string) { const v = this.m.get(k); return typeof v === 'boolean' ? v : undefined; }
  getNumber(k: string) { const v = this.m.get(k); return typeof v === 'number' ? v : undefined; }
  delete(k: string) { this.m.delete(k); }
  contains(k: string) { return this.m.has(k); }
  getAllKeys() { return [...this.m.keys()]; }
  clearAll() { this.m.clear(); }
  recrypt() {}
}

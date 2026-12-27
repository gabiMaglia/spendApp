/**
 * `expo-file-system` en memoria, con la API de SDK 54 que usa la app. Uso:
 * `jest.mock('expo-file-system', () => require('@/src/test-utils/archivosDeMentira').modulo);`
 */
export const disco = new Map<string, string>();

const unir = (partes: unknown[]): string => {
  const trozos: string[] = [];
  for (const t of partes.map(p => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/').replace('file://', '').split('/')) {
    if (t === '..') trozos.pop();
    else if (t) trozos.push(t);
  }
  return `file:///${trozos.join('/')}`;
};

class File {
  uri: string;
  constructor(...partes: unknown[]) { this.uri = unir(partes); }
  get name() { return this.uri.split('/').pop()!; }
  get exists() { return disco.has(this.uri); }
  write(c: string) { disco.set(this.uri, c); }
  async text() {
    const c = disco.get(this.uri);
    if (c === undefined) throw new Error('no existe');
    return c;
  }
  delete() { disco.delete(this.uri); }
}

class Directory {
  uri: string;
  constructor(...partes: unknown[]) { this.uri = unir(partes); }
  get name() { return this.uri.split('/').pop()!; }
  get exists() { return [...disco.keys()].some(k => k.startsWith(`${this.uri}/`)); }
  list(): (File | Directory)[] {
    const hijos = new Map<string, File | Directory>();
    for (const k of disco.keys()) {
      if (!k.startsWith(`${this.uri}/`)) continue;
      const [primero, ...resto] = k.slice(this.uri.length + 1).split('/');
      hijos.set(primero, resto.length ? new Directory(this.uri, primero) : new File(this.uri, primero));
    }
    return [...hijos.values()];
  }
}

export const CACHE = 'file:///app/Library/Caches';
export const modulo = { File, Directory, Paths: { get cache() { return new Directory(CACHE); } } };

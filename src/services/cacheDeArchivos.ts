/**
 * Las copias que dejan en claro el selector de archivos, la cámara, el recorte
 * y el compartir (T-367). Se borra lo que ya ningún dato guardado nombra.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { createSecureStorage, almacenDegradado, SECURE_IDS } from '@/src/utils/secureStorage';
import { flushScopedWrites } from '@/src/store/userScope';

/** Dónde escriben DocumentPicker, ImagePicker e ImageManipulator (SDK 54). */
const CARPETAS = ['DocumentPicker', 'ImagePicker', 'ImageManipulator'];
/** Respaldo, CSV y diagnóstico que se escriben para compartir. */
const PARA_COMPARTIR = /^hushsplit-.+\.(hushsplit|csv|json)$/;

/** Los que la hoja de compartir todavía está usando. */
export const enUso = new Set<string>();

export function borrarArchivo(uri: string): void {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch { /* queda para la próxima limpieza */ }
}

function vaciar(dir: () => Directory, seBorra: (nombre: string) => boolean): void {
  try {
    const d = dir();
    if (!d.exists) return;
    for (const item of d.list()) {
      if (item instanceof File && seBorra(item.name)) borrarArchivo(item.uri);
    }
  } catch { /* … */ }
}

function arreglo(raw: string | undefined): unknown[] {
  const v: unknown = JSON.parse(raw!);
  if (!Array.isArray(v)) throw new Error('forma inesperada');
  return v;
}

/**
 * Que no haya excepción no alcanza: los recibos los nombran sólo los gastos, y
 * tienen que estar todos y enteros.
 */
function gastosCompletos(): boolean {
  const gastos = createSecureStorage('expenses');
  const claves = gastos.getAllKeys();
  // Hubo un blob ilegible: lo que se rescató puede no nombrar todo.
  if (claves.some(k => k.includes('.corrupto'))) return false;
  for (const k of claves) {
    if (k !== 'data_v1' && !k.startsWith('data_v1::u:')) continue;
    if (!arreglo(gastos.getString(k)).every(x => !!x && typeof x === 'object')) return false;
  }
  const auth = createSecureStorage('auth');
  const lista = (k: string) => (auth.contains(k) ? arreglo(auth.getString(k)) : []);
  // Las absorbidas en otra cuenta se purgan: no tener gastos es lo esperado.
  const absorbidas = new Set<unknown>(
    (lista('acct::merged_scopes') as { scope: string }[]).map(m => m.scope),
  );
  for (const k of auth.getAllKeys()) {
    if (k.startsWith('alias_v1::u:')) lista(k).filter(id => !k.endsWith(`::u:${id}`)).forEach(id => absorbidas.add(id));
  }
  return (lista('acct::known') as { accountId: string }[]).every(
    a => typeof a?.accountId === 'string'
      && (absorbidas.has(a.accountId) || claves.includes(`data_v1::u:${a.accountId}`)),
  );
}

/** Todo lo guardado, de todas las cuentas; `null` ante cualquier duda. */
function loGuardado(): string | null {
  try {
    if (almacenDegradado()) return null;
    flushScopedWrites();
    if (!gastosCompletos()) return null;
    return SECURE_IDS.map(id => {
      const s = createSecureStorage(id);
      return s.getAllKeys().map(k => s.getString(k) ?? '').join('\n');
    }).join('\n');
  } catch {
    return null;
  }
}

export function limpiarCacheDeArchivos(): void {
  const guardado = loGuardado();
  if (guardado === null) return;
  const sinDuenio = (nombre: string) => !guardado.includes(nombre);
  for (const c of CARPETAS) vaciar(() => new Directory(Paths.cache, c), sinDuenio);
  vaciar(() => new Directory(Paths.cache), n => PARA_COMPARTIR.test(n) && !enUso.has(n));
  // iOS: el selector deja además una copia en `tmp/<bundle>-Inbox`.
  try {
    for (const d of new Directory(Paths.cache, '..', '..', 'tmp').list()) {
      if (d instanceof Directory && d.name.endsWith('-Inbox')) vaciar(() => d, () => true);
    }
  } catch { /* sin tmp (Android) */ }
}

/**
 * Las copias que dejan en claro el selector de archivos, la cámara, el recorte
 * y el compartir (T-367). Se borra lo que ya ningún dato guardado nombra.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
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

export function limpiarCacheDeArchivos(): void {
  let guardado: string;
  try {
    flushScopedWrites();
    // De todas las cuentas: lo que usa otra no se toca. Si algo no se puede
    // leer, no se borra nada.
    guardado = SECURE_IDS.map(id => {
      const s = createSecureStorage(id);
      return s.getAllKeys().map(k => s.getString(k) ?? '').join('\n');
    }).join('\n');
  } catch {
    return;
  }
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

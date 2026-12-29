import { createSecureStorage, type SecureId } from '@/src/utils/secureStorage';
import { INBOX_MAX, kAlias, kAliasDeArchivo, kArchived, kBloqueados, kInbox, kPendienteDrenaje } from './ranuras';

/**
 * **El id viejo pasa a ser un alias del nuevo** (T-048 · D-1).
 *
 * Es la única línea de esta fusión que no copia datos: anota que las dos
 * identidades son la misma persona, para que los registros que quedaron
 * escritos a nombre de la vieja —que son TODOS los de la cuenta absorbida, y no
 * se reescriben nunca (D-6)— sigan siendo suyos al leerlos.
 *
 * Va acá, adentro de `mergeAccounts`, y no en el llamador: fusionar sin dejar el
 * alias es exactamente el defecto de T-048, y hay tres caminos que fusionan
 * (`linked`, `confirm` con directorio y `confirm` degradado). Escribirlo en el
 * único punto por el que pasan los tres es lo que hace que no se pueda olvidar.
 *
 * **Es transitivo**: se heredan también los alias del origen, así que A→B y
 * después B→C deja `alias(C) = {A, B}`. Sin esa unión, la primera identidad se
 * perdería en la segunda fusión y sus grupos volverían a desaparecer.
 *
 * Se escribe bajo el scope DESTINO, que es el que sobrevive: el del origen se
 * purga a los 30 días.
 *
 * T-415: la que en alguna de las dos cuentas estaba enlazada acá (el id de origen
 * lo está ahora) queda como enlazada; las demás siguen siendo «de un archivo».
 */
export function mergeAlias(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('auth');

  const leer = (clave: string): string[] => {
    const raw = storage.getString(clave);
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return []; // dato corrupto: se degrada a "sin alias", nunca a uno inventado
    }
  };

  const enlazadas = new Set([fromAccountId, ...[toAccountId, fromAccountId].flatMap(uid => {
    const deArchivo = leer(kAliasDeArchivo(uid));
    return leer(kAlias(uid)).filter(id => !deArchivo.includes(id));
  })]);
  const set = new Set([...leer(kAlias(toAccountId)), ...leer(kAlias(fromAccountId)), fromAccountId]);
  set.delete(toAccountId); // una cuenta no es alias de sí misma
  // Primero la marca: un corte entre las dos no deja una de archivo como enlazada.
  storage.set(kAliasDeArchivo(toAccountId), JSON.stringify([...set].filter(id => !enlazadas.has(id))));
  storage.set(kAlias(toAccountId), JSON.stringify([...set]));
}

/**
 * **Las marcas de «este grupo todavía no drenó» se UNEN** (T-089).
 *
 * La unión es el lado seguro y por eso no se piensa dos veces: heredar una marca
 * de más cuesta un drenaje que quizá no hacía falta; perder una cuesta que la
 * cuenta destino publique el estado de un grupo que acaba de heredar sin haber
 * leído su buzón — que es exactamente el defecto que T-089 cierra.
 *
 * Va aparte de `mergeAccountData` por lo mismo que los archivados: es un
 * `string[]` bajo su propia clave, no una lista de registros con `updatedAt`.
 */
export function mergePendingDrain(
  fromAccountId: string, toAccountId: string,
  clave: (uid: string) => string = kPendienteDrenaje,
  bucket: SecureId = 'groupkeys',
): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage(bucket);

  const leer = (uid: string): string[] => {
    const raw = storage.getString(clave(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  storage.set(
    clave(toAccountId),
    JSON.stringify([...new Set([...leer(toAccountId), ...origen])]),
  );
}

/**
 * Grupos archivados. Viven en el bucket `groups` pero bajo `archived_v1`, y el
 * merge de listas sólo mira `data_v1` — por eso se perdían.
 *
 * Es una UNIÓN: las dos cuentas son la misma persona, y si guardó un grupo en
 * cualquiera de sus identidades quiso guardarlo. Perder el archivado le hace
 * reaparecer grupos que ya había ordenado.
 */
export function mergeArchived(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('groups');
  const k = kArchived;

  const leer = (uid: string): string[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  storage.set(k(toAccountId), JSON.stringify([...new Set([...leer(toAccountId), ...origen])]));
}

/**
 * Personas bloqueadas (T-235). Misma forma y mismo criterio que los archivados:
 * UNIÓN — las dos cuentas son la misma persona, y si bloqueó a alguien en
 * cualquiera de sus identidades no quiere volver a verlo.
 */
export function mergeBloqueos(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('comments');
  const k = kBloqueados;

  const leer = (uid: string): string[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  storage.set(k(toAccountId), JSON.stringify([...new Set([...leer(toAccountId), ...origen])]));
}

/**
 * Bandeja de avisos.
 *
 * Va aparte porque no tiene `updatedAt` —el acuse es local y no sincroniza— así
 * que `mergeAccountData`, que resuelve por LWW, no aplica.
 *
 * Decisión del PO (2026-08-30): **todo se fusiona al enlazar cuentas.** Las dos
 * identidades son la misma persona; lo que pasó bajo una le pasó a ella.
 *
 * Se une por `id` y **el acuse gana si existe en cualquiera de las dos**: un
 * aviso ya leído no puede volver a aparecer sin leer, porque haría subir el
 * badge por algo que la persona ya miró. Se ordena por fecha y se recorta al
 * mismo tope que el store, descartando lo más viejo.
 */
export function mergeNotices(fromAccountId: string, toAccountId: string): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('notices');
  const k = kInbox;

  type Item = { id: string; createdAt: number; readAt: number | null };
  const leer = (uid: string): Item[] => {
    const raw = storage.getString(k(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;

  const porId = new Map<string, Item>();
  for (const it of [...leer(toAccountId), ...origen]) {
    const previo = porId.get(it.id);
    if (!previo) { porId.set(it.id, it); continue; }
    // El acuse gana sobre el no-acuse, venga de la cuenta que venga.
    porId.set(it.id, { ...previo, readAt: previo.readAt ?? it.readAt });
  }

  const items = [...porId.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, INBOX_MAX);
  storage.set(k(toAccountId), JSON.stringify(items));
}

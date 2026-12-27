import type { SimpleStorage } from '@/src/utils/createStorage';
import { recordError } from '@/src/services/errorLog';

// Aislamiento de datos por cuenta: cada usuario logueado tiene su propio
// namespace de persistencia. Sin esto, dos cuentas en el mismo device
// compartirían balances/config. `tierStore` ya scopea por su cuenta; acá
// scopeamos los stores de datos y settings.

export function activeUserId(): string | null {
  // T-217: `require` perezoso. `authStore` → `accountLink` → `identityStore`
  // importan esta misma store; traer `authStore` arriba del archivo cerraba
  // un ciclo de carga. Acá sólo se lee el usuario al LLAMAR, nunca al cargar.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useAuthStore } = require('@/src/store/authStore') as typeof import('@/src/store/authStore');
  return useAuthStore.getState().currentUser?.id ?? null;
}

// ── Congelado por cuenta (T-265) ─────────────────────────────────────────
// Mientras se borra una cuenta su sesión sigue viva (el servidor la necesita),
// y `activeUserId()` seguiría devolviendo su uid: cualquier guardado resucitaría
// lo recién barrido. Congelado = ninguna escritura/borrado scopeado de ese uid,
// tampoco las diferidas que se vuelquen después. Vive en memoria a propósito.
const congelados = new Set<string>();
export function congelarScope(uid: string): void { congelados.add(uid); }
export function liberarScope(uid: string): void { congelados.delete(uid); }
export function scopeCongelado(uid: string): boolean { return congelados.has(uid); }

function scopedKey(base: string, uid: string): string {
  return `${base}::u:${uid}`;
}
function legacyFlagKey(base: string): string {
  return `${base}::legacy_migrated_v1`;
}

// ── Escritor diferido (T-156) ────────────────────────────────────────────
//
// Agrupa escrituras seguidas a la misma clave en 1 sola escritura a MMKV, con
// serialización perezosa (el `JSON.stringify` corre una sola vez, al vaciar,
// no en cada acción del usuario). Motivación: una pantalla que dispara muchos
// `addExpense`/`updateGroup` seguidos (import, merge de sync) hacía un
// `storage.set` por cada uno, cada uno con su propio stringify del array
// entero — trabajo de más en el hilo de JS que nadie necesitaba ver.
//
// El uid se captura AL PROGRAMAR, no al vaciar (fila U3 de la tabla): si la
// cuenta activa cambia mientras la escritura está pendiente, lo pendiente
// sigue siendo de la cuenta que lo pidió, nunca de la que quedó activa.
//
// La clave del mapa incluye la identidad del `storage`: varios stores repiten
// el mismo `base` ('data_v1') pero en buckets MMKV distintos — sin esto, dos
// pendientes de stores distintos con el mismo `base` se pisarían entre sí.
//
// Ventana residual: el paso a background/inactive y un merge de cuentas
// vacían lo pendiente explícitamente (ver `flushOnBackground.ts` y
// `accountLink.ts#mergeAccounts`), pero si el SO mata el proceso SIN pasar
// por ninguno de los dos —un kill duro, no un backgrounding normal— esa
// escritura nunca llega a vaciarse. Lo que se puede perder en ese caso son,
// como mucho, los últimos ~300ms de ediciones (un `SCOPED_WRITE_DELAY_MS` de
// margen), nunca más que eso: cada escritura nueva reinicia su propio timer,
// pero ninguna espera más que este valor desde la última.
export const SCOPED_WRITE_DELAY_MS = 300;
/** Espera antes de reintentar una escritura que falló (disco lleno). */
const REINTENTO_MS = 5_000;

type Pendiente = {
  uid: string;
  storage: SimpleStorage;
  key: string;
  serialize: () => string;
  timer: ReturnType<typeof setTimeout>;
};

const pendientesPorStorage = new Map<SimpleStorage, Map<string, Pendiente>>();

function mapaDe(storage: SimpleStorage): Map<string, Pendiente> {
  let m = pendientesPorStorage.get(storage);
  if (!m) { m = new Map(); pendientesPorStorage.set(storage, m); }
  return m;
}

function vaciar(storage: SimpleStorage, key: string): void {
  const mapa = pendientesPorStorage.get(storage);
  const p = mapa?.get(key);
  if (!p) return;
  clearTimeout(p.timer);
  // T-343: se descarta DESPUÉS de escribir. Con el disco lleno `set` tira, y el
  // próximo vaciado tiene que volver a encontrarla: si no, el cursor de sync
  // avanza sin el dato en disco.
  try {
    if (!scopeCongelado(p.uid)) p.storage.set(key, p.serialize());
  } catch (e) {
    p.timer = programar(storage, key, REINTENTO_MS);
    anotarFallo(key);
    throw e;
  }
  mapa!.delete(key);
  anotarRecuperacion(key);
}

/**
 * Claves que no se pudieron escribir. El diagnóstico anota el episodio una vez al
 * empezar y otra al terminar (con el disco lleno la primera puede no guardarse),
 * sin la clave: lleva el id de la cuenta.
 */
const sinEscribir = new Set<string>();

function anotarFallo(key: string): void {
  if (sinEscribir.size === 0) anotar('storage.escritura_diferida_fallo');
  sinEscribir.add(key);
}

function anotarRecuperacion(key: string): void {
  if (sinEscribir.delete(key) && sinEscribir.size === 0) anotar('storage.escritura_diferida_recuperada');
}

function anotar(message: string): void {
  recordError({ message, fatal: false, screen: 'storage' });
}

function programar(storage: SimpleStorage, key: string, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    // Un `throw` acá no lo atrapa nadie; `vaciar` ya dejó agendado el reintento.
    try { vaciar(storage, key); } catch { /* disco lleno */ }
  }, ms);
  // `unref` no existe en el timer de React Native (número, no `Timeout`) —
  // por eso opcional. En Jest/Node evita que un timer colgado (un test que no
  // vació ni avanzó los fake timers) mantenga vivo el proceso.
  (timer as unknown as { unref?: () => void }).unref?.();
  return timer;
}

/**
 * Programa una escritura scopeada al usuario activo, agrupando escrituras
 * seguidas a la misma clave. Sin usuario activo → no-op (fila U6).
 */
export function writeScopedLazy(storage: SimpleStorage, base: string, serialize: () => string): void {
  const uid = activeUserId();
  if (!uid || scopeCongelado(uid)) return;
  const key = scopedKey(base, uid); // uid capturado AHORA (fila U3)

  const mapa = mapaDe(storage);
  const previo = mapa.get(key);
  if (previo) clearTimeout(previo.timer);

  mapa.set(key, { uid, storage, key, serialize, timer: programar(storage, key, SCOPED_WRITE_DELAY_MS) });
}

/**
 * Vacía YA toda escritura pendiente (todos los stores). Tira si alguna no se
 * pudo guardar, después de intentar el resto: quien avanza un cursor de sync
 * detrás de este volcado no puede creer que el dato está en disco.
 */
export function flushScopedWrites(): void {
  let fallo: { error: unknown } | undefined;
  for (const [storage, mapa] of pendientesPorStorage) {
    for (const key of [...mapa.keys()]) {
      try { vaciar(storage, key); } catch (error) { fallo ??= { error }; }
    }
  }
  if (fallo) throw fallo.error;
}

/** El mismo volcado para quien no tiene nada que hacer ante el fallo (background, cambio de cuenta). */
export function intentarVaciado(): void {
  try { flushScopedWrites(); } catch { /* queda pendiente y se reintenta */ }
}

/** Cancela toda escritura pendiente SIN escribirla. Para un borrado/wipe. */
export function discardScopedWrites(): void {
  sinEscribir.clear();
  for (const mapa of pendientesPorStorage.values()) {
    for (const p of mapa.values()) clearTimeout(p.timer);
    mapa.clear();
  }
}

/**
 * Lee un valor string scopeado por el usuario activo. Si el usuario todavía no
 * guardó nada bajo su scope PERO existe data "legacy" sin scope (de antes del
 * aislamiento por cuenta), la migra UNA sola vez al primer usuario que hidrata
 * y borra la vieja compartida (para que otras cuentas no la vean). Sin usuario
 * activo (deslogueado) → undefined (los stores quedan vacíos).
 */
export function readScoped(storage: SimpleStorage, base: string): string | undefined {
  const uid = activeUserId();
  if (!uid) return undefined;
  const key = scopedKey(base, uid);

  // Fila U4: si hay una escritura diferida pendiente para ESTA clave, se
  // vacía antes de leer — quien lee tiene que ver el último valor, no el
  // que todavía está esperando el debounce.
  try {
    vaciar(storage, key);
  } catch {
    // Disco lleno: lo pendiente ES el último valor, y una lectura no puede tirar.
    const pendiente = pendientesPorStorage.get(storage)?.get(key);
    if (pendiente) return pendiente.serialize();
  }

  const scoped = storage.getString(key);
  if (scoped !== undefined) return scoped;

  const legacy = storage.getString(base);
  if (legacy !== undefined && storage.getBoolean(legacyFlagKey(base)) !== true && !scopeCongelado(uid)) {
    storage.set(key, legacy);
    storage.set(legacyFlagKey(base), true);
    storage.delete(base);
    return legacy;
  }
  return undefined;
}

/** Escribe un valor string en el scope del usuario activo. Sin usuario → no-op. */
export function writeScoped(storage: SimpleStorage, base: string, value: string): void {
  const uid = activeUserId();
  if (!uid || scopeCongelado(uid)) return;
  storage.set(scopedKey(base, uid), value);
}

/**
 * Borra un valor scopeado del usuario activo. Sin usuario → no-op (mismo
 * criterio que `readScoped`/`writeScoped`: sin cuenta activa no hay scope al
 * que aplicar la operación).
 *
 * T-191: lo necesita el puerto `almacen` que el núcleo de `relay` recibe del
 * adaptador (`adaptadorHushSplit.ts`) — el ledger de rebanadas publicadas y
 * el registro de rebanadas aplicadas necesitan poder OLVIDAR una entrada
 * (borrar grupo, cambiar clave), no sólo leer/escribir.
 */
export function deleteScoped(storage: SimpleStorage, base: string): void {
  const uid = activeUserId();
  if (!uid || scopeCongelado(uid)) return;
  storage.delete(scopedKey(base, uid));
}

/** Lee un booleano scopeado, con default si no hay valor / no hay usuario. */
export function readScopedBool(storage: SimpleStorage, base: string, def: boolean): boolean {
  const uid = activeUserId();
  if (!uid) return def;
  return storage.getBoolean(scopedKey(base, uid)) ?? def;
}

/**
 * T-264: guarda el crudo de un blob ilegible en `<base>.corrupto::u:<uid>`.
 * Conserva el sufijo de scope a propósito: así el borrado de cuenta
 * (`barrerScope`) también se lleva el respaldo. No pisa uno previo: el primero
 * es el que tiene los datos; los siguientes ya son lo que quedó después.
 */
export function respaldarCrudo(storage: SimpleStorage, base: string, raw: string): void {
  const uid = activeUserId();
  if (!uid || scopeCongelado(uid)) return;
  const key = scopedKey(`${base}.corrupto`, uid);
  if (storage.getString(key) !== undefined) return;
  storage.set(key, raw);
}

/** Escribe un booleano en el scope del usuario activo. Sin usuario → no-op. */
export function writeScopedBool(storage: SimpleStorage, base: string, value: boolean): void {
  const uid = activeUserId();
  if (!uid || scopeCongelado(uid)) return;
  storage.set(scopedKey(base, uid), value);
}

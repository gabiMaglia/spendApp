import { createSecureStorage, almacenDegradado } from '@/src/utils/secureStorage';
import { bucketsAbiertos } from '@/src/utils/createStorage';
import { AUTH_KEYS } from '../authKeys';
import { RANURAS_FUSION, SUFIJO } from './ranuras';

/**
 * Los scopes fusionados NO se borran en el momento: si la fusión sale mal, los
 * datos originales siguen ahí y se puede volver atrás. Pero sin límite eso deja
 * una copia completa acumulada por cada enlace, para siempre.
 *
 * Política: se anota la fecha del enlace y el scope se purga recién pasado el
 * período de gracia, en un arranque posterior de la app. Suficiente para
 * recuperar datos si algo salió mal, y acotado en el tiempo.
 */
const MERGED_LOG = 'acct::merged_scopes';
export const MERGE_GRACE_DAYS = 30;

type MergedEntry = { scope: string; at: number };

function readMergeLog(): MergedEntry[] {
  const raw = createSecureStorage('auth').getString(MERGED_LOG);
  if (!raw) return [];
  try { return JSON.parse(raw) as MergedEntry[]; } catch { return []; }
}

function writeMergeLog(entries: MergedEntry[]): void {
  createSecureStorage('auth').set(MERGED_LOG, JSON.stringify(entries));
}

export function recordMerge(scope: string, now: number = Date.now()): void {
  const log = readMergeLog().filter(e => e.scope !== scope);
  log.push({ scope, at: now });
  writeMergeLog(log);
}

/** Las cuentas que este teléfono sumó a otra en los últimos 30 días. */
export function cuentasFusionadas(): string[] {
  return readMergeLog().map(e => e.scope);
}

/**
 * La cuenta activa, leída del storage y NO de `authStore`.
 *
 * Importar el store desde acá cerraría un ciclo (`authStore` → `accountLink`).
 * Además esto corre en el arranque, antes de que el store esté hidratado.
 */
function scopeActivo(): string | null {
  try {
    const raw = createSecureStorage('auth').getString(AUTH_KEYS.USER);
    return raw ? (JSON.parse(raw) as { id?: string }).id ?? null : null;
  } catch {
    return null; // dato corrupto: no se purga nada, que es el lado seguro
  }
}

/**
 * Saca del log de fusiones las entradas de un scope (T-074 §3.2·C).
 *
 * `acct::merged_scopes` es una lista **sin scope**: si la cuenta se borra sin
 * limpiarla, queda una entrada apuntando para siempre a datos que ya no están.
 */
export function olvidarFusionesDe(scope: string): void {
  writeMergeLog(readMergeLog().filter(e => e.scope !== scope));
}

/**
 * Borra TODO lo de una cuenta de todos los buckets.
 *
 * Se extrajo de `purgeMergedScopes` para que el borrado de cuenta (T-074) use
 * **esta misma** función y no una copia: dos barridos separados es exactamente
 * cómo la fusión y la purga se desincronizaron en T-057.
 */
export function barrerScope(scope: string): void {
  const sufijo = `${SUFIJO}${scope}`;
  for (const bucket of bucketsAbiertos().values()) {
    for (const key of bucket.getAllKeys()) {
      if (key.endsWith(sufijo)) bucket.delete(key);
    }
  }

  // Las ranuras igual, por si un bucket todavía no se abrió en este arranque:
  // un módulo con import perezoso no está registrado hasta que alguien lo
  // toca, y la purga corre temprano.
  for (const r of RANURAS_FUSION) r.storage().delete(r.key(scope));
}

/**
 * Borra los datos de los scopes fusionados hace más de `MERGE_GRACE_DAYS`.
 * Se llama en el arranque; devuelve los scopes purgados.
 */
export function purgeMergedScopes(now: number = Date.now()): string[] {
  const graceMs = MERGE_GRACE_DAYS * 24 * 60 * 60 * 1000;
  // Con un bucket en memoria se olvidaría el scope sin haberlo barrido (T-367).
  if (almacenDegradado()) return [];
  const log = readMergeLog();
  const expired = log.filter(e => now - e.at >= graceMs);
  if (expired.length === 0) return [];

  /**
   * **Nunca se purga el scope en el que estamos parados.**
   *
   * No debería poder pasar —al fusionar, el índice de identidad reapunta el
   * proveedor a la cuenta destino— pero `confirmLink` puede dejar una entrada
   * vieja apuntando al scope absorbido, y ahí sí se entra con esa sesión. Como
   * borrar es irreversible, el caso raro se resuelve NO borrando: la entrada
   * del log se queda y se reintenta en el próximo arranque.
   */
  const activo = scopeActivo();
  // Ni el invitado al que «Continuar sin cuenta» vuelve: un respaldo pudo
  // traerlo de nuevo después de sumado (T-368).
  const invitado = createSecureStorage('auth').getString(AUTH_KEYS.GUEST_PENDING);
  const aPurgar = expired.filter(e => e.scope !== activo && e.scope !== invitado);
  if (aPurgar.length === 0) return [];

  for (const { scope } of aPurgar) {
    /**
     * **Se BARRE, no se enumera** (T-060).
     *
     * Antes esto recorría `RANURAS_FUSION`, o sea lo que la FUSIÓN copia. Y «excluido
     * de fusionarse» no es «excluido de borrarse»: las nueve entradas de
     * `EXCLUIDOS_FUSION` son datos scopeados por cuenta que la fusión no hereda
     * a propósito, y que la purga tampoco tocaba — quedaban para siempre,
     * contra la política de gracia de 30 días que este archivo declara.
     *
     * El arreglo no podía ser una lista más. Es la TERCERA vez que la misma
     * clase de bug aparece: T-055 (un guard que sólo miraba `src/store`),
     * T-057 (fusión y purga desincronizadas) y ésta. Las tres eran una lista
     * que alguien tenía que acordarse de actualizar.
     *
     * Barrer el sufijo de la cuenta en cada bucket abierto no depende de que
     * nadie se acuerde de nada: si una clave lleva el scope, se va. El registro
     * de buckets también se llena solo (`bucketsAbiertos`).
     */
    barrerScope(scope);
  }

  const purgados = new Set(aPurgar.map(e => e.scope));
  writeMergeLog(log.filter(e => now - e.at < graceMs || !purgados.has(e.scope)));
  return aPurgar.map(e => e.scope);
}

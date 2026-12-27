import { createSecureStorage } from '@/src/utils/secureStorage';

/**
 * El diario del borrado de cuenta (T-074 §4).
 *
 * El problema de este ticket no es qué borrar: es el **orden**, y que el orden
 * se pueda interrumpir. Los topics del buzón se derivan de las claves de grupo
 * y de los secretos de contacto —datos que el borrado destruye— y purgarlos
 * necesita red, que puede no haber.
 *
 * Por eso los topics se derivan y se anotan ANTES de tocar nada. A partir de
 * que este diario existe, el borrado es **reanudable**: si la app se cierra en
 * el medio, el arranque siguiente lo termina.
 *
 * **No guarda ni un dato del usuario:** un id de cuenta, hashes opacos (los
 * topics ya son digests) y dos números. Vive **sin scope** a propósito: tiene
 * que sobrevivir al barrido que borra el scope.
 */
// El mismo bucket que `authStore` (`authStore.ts:13`), y por el mismo camino:
// `auth` es un id cifrado, y abrirlo con `createStorage` daría OTRA instancia
// para el mismo id — escrituras que el resto de la app no ve.
const storage = createSecureStorage('auth');
const KEY = 'acct::delete_pending';

export type DeleteJournal = {
  accountId: string;
  /** Topics ya derivados. Los que quedan por purgar. */
  pendientes: string[];
  /** Cuántos se purgaron. Para diagnóstico y para la UI de reintento. */
  purgados: number;
  /** `true` si era la última cuenta: al terminar hay que destruir la prenda. */
  ultimaCuenta: boolean;
  startedAt: number;
  /**
   * T-314: por topic de grupo, el estado final anonimizado que se publica
   * DESPUÉS de purgarlo. Ya sellado y firmado: el diario no guarda nada legible,
   * y el reintento puede publicarlo sin las claves que el borrado destruyó.
   */
  finales?: Record<string, string[]>;
  /** Identidades que se borran con la cuenta (T-359). Sus alias se van con ella. */
  enlazadas?: string[];
  /** `sender` con el que salen los `finales`. */
  emisor?: string;
  /** Uid del servidor de quien pidió el borrado. Ausente en diarios de 1.0.9. */
  uidServidor?: string;
  /** Con `uidServidor` vacío dice que no hubo cuenta en el servidor. */
  invitado?: boolean;
  /** El invitado tuvo cuenta en el servidor, aunque su sesión ya no esté (T-352). */
  huboAlta?: boolean;
  /** `false` hasta que las salidas, el perfil anónimo y los `finales` están. */
  preparado?: boolean;
  /** Para rehacer la preparación si la app muere antes de terminarla. */
  nombreAnonimo?: string;
  /** Lo local ya se barrió y se cerró sesión: si la cuenta vuelve, entró de nuevo. */
  salio?: boolean;
  /**
   * La cuenta en el servidor (auditoría pre-tiendas, B-1). `'pendiente'` = no
   * se pudo borrar (sin red): la sesión del buzón se conserva y se reintenta al
   * arrancar. Ausente en diarios anteriores: se trata como ya resuelta.
   */
  cuentaEnServidor?: 'pendiente' | 'borrada' | 'abandonada';
  /** Intentos que terminaron en «sin sesión»: tope para no reintentar para siempre. */
  intentosSinSesion?: number;
};

/** Uno por cuenta (T-352): borrar otra con uno pendiente no lo puede pisar. */
const claveDe = (accountId: string) => `${KEY}/${accountId}`;

function leer(clave: string): DeleteJournal | null {
  const raw = storage.getString(clave);
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as DeleteJournal;
    // Un diario corrupto se descarta en vez de trabar el arranque para siempre:
    // lo peor que pasa es que queden sobres hasta el TTL de 30 días.
    return j && typeof j.accountId === 'string' && Array.isArray(j.pendientes) ? j : null;
  } catch {
    return null;
  }
}

/** Todos, incluido el de versiones anteriores, que vivía en `KEY` a secas. */
export function readJournals(): DeleteJournal[] {
  const propios = storage.getAllKeys()
    .filter(k => k.startsWith(`${KEY}/`))
    .map(leer)
    .filter((j): j is DeleteJournal => !!j);
  const anterior = leer(KEY);
  return anterior && !propios.some(j => j.accountId === anterior.accountId) ? [anterior, ...propios] : propios;
}

/** El de una cuenta; sin ella, cualquiera (¿queda algo por hacer?). */
export function readJournal(accountId?: string): DeleteJournal | null {
  return readJournals().find(j => !accountId || j.accountId === accountId) ?? null;
}

export const hayCuentaPendienteEnServidor = (): boolean =>
  readJournals().some(j => j.cuentaEnServidor === 'pendiente');

export function writeJournal(j: DeleteJournal): void {
  storage.set(claveDe(j.accountId), JSON.stringify(j));
  if (leer(KEY)?.accountId === j.accountId) storage.delete(KEY);
}

/** Sin cuenta, se van todos. */
export function clearJournal(accountId?: string): void {
  for (const k of storage.getAllKeys()) {
    if (k !== KEY && !k.startsWith(`${KEY}/`)) continue;
    if (!accountId || leer(k)?.accountId === accountId) storage.delete(k);
  }
}

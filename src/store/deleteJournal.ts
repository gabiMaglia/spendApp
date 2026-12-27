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
  /** Como `finales`, sólo con los datos: ni perfil ni mi salida (T-395). */
  sinPerfil?: Record<string, string[]>;
  /** Grupos cuyo estado final no se pudo armar: no se purgan antes del plazo. */
  sinArmar?: string[];
  /** Topics ya purgados que siguen pendientes de reponer. */
  vaciados?: string[];
  /** Días (desde 1970) en que algo falló teniendo red y sin ser por cuota. */
  diasConFalla?: number[];
  /** La última pasada se cortó por la cuota: queda para la siguiente. */
  frenadoPorCuota?: boolean;
  /** Algo se dio por cerrado sin poder limpiarlo: hay que decirlo. */
  sinLimpiar?: boolean;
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
   * arrancar. Falta sólo en lo guardado por versiones anteriores (ver `alDia`).
   */
  cuentaEnServidor?: 'pendiente' | 'borrada' | 'abandonada';
  /** Intentos que terminaron en «sin sesión»: tope para no reintentar para siempre. */
  intentosSinSesion?: number;
  /** Lo escribió 1.0.7 o 1.0.9 y se cortó antes de llegar al servidor (T-389). */
  deVersionAnterior?: boolean;
};

/**
 * 1.0.7 y 1.0.9 anotan `'pendiente'` ANTES de llamar a `delete_my_account`: sin
 * el campo, al servidor nunca se le pidió nada. Tampoco decían si era invitado, y
 * el id no lo dice (los de Google y Apple también son UUID): se avisa igual.
 */
function alDia(j: DeleteJournal): DeleteJournal {
  if (j.cuentaEnServidor) return j;
  return { ...j, cuentaEnServidor: 'pendiente', deVersionAnterior: true };
}

/**
 * Uno por cuenta (T-352): borrar otra con uno pendiente no lo puede pisar. Van
 * en una lista bajo la misma clave, para que ninguna clave nombre a la cuenta.
 * Las versiones anteriores guardaban ahí uno solo, suelto.
 */
export function readJournals(): DeleteJournal[] {
  const raw = storage.getString(KEY);
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as DeleteJournal | DeleteJournal[];
    // Un diario corrupto se descarta en vez de trabar el arranque para siempre:
    // lo peor que pasa es que queden sobres hasta el TTL de 30 días.
    return (Array.isArray(v) ? v : [v])
      .filter(j => !!j && typeof j.accountId === 'string' && Array.isArray(j.pendientes))
      .map(alDia);
  } catch {
    return [];
  }
}

/** El de una cuenta; sin ella, cualquiera (¿queda algo por hacer?). */
export function readJournal(accountId?: string): DeleteJournal | null {
  return readJournals().find(j => !accountId || j.accountId === accountId) ?? null;
}

export const hayCuentaPendienteEnServidor = (): boolean =>
  readJournals().some(j => j.cuentaEnServidor === 'pendiente');

function guardarLista(lista: DeleteJournal[]): void {
  if (lista.length === 0) storage.delete(KEY);
  else storage.set(KEY, JSON.stringify(lista));
}

export function writeJournal(j: DeleteJournal): void {
  const otros = readJournals().filter(o => o.accountId !== j.accountId);
  guardarLista([...otros, j]);
}

/** Sin cuenta, se van todos. */
export function clearJournal(accountId?: string): void {
  guardarLista(accountId ? readJournals().filter(j => j.accountId !== accountId) : []);
}

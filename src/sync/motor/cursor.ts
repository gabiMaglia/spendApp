import { createSecureStorage } from '@/src/utils/secureStorage';
import { activeUserId, readScoped, writeScoped, deleteScoped } from '@/src/store/userScope';

/**
 * Cursores por topic e id de dispositivo (T-189: extraído de `relayEngine.ts`).
 *
 * El cursor se persiste, no vive en memoria. Si se reiniciara en cada
 * arranque, cada apertura de la app volvería a bajar y re-aplicar toda la
 * cola. Funciona (el merge es idempotente) pero desperdicia batería y datos
 * en algo que ya se hizo.
 */

const storage = createSecureStorage('groupkeys');
const CURSOR_PREFIX = 'cursor::';

/**
 * T-315 (SYN-2): el cursor es de la CUENTA, como los datos que resume. El
 * `v2` hace que el cursor viejo (`cursor::<topic>`, del aparato) no se herede:
 * quien actualiza relee cada grupo una vez desde cero. Es idempotente, y
 * recupera lo que ese cursor ya se había saltado.
 */
const base = (topic: string) => `${CURSOR_PREFIX}v2::${topic}`;
/** Marca «esta relectura desde cero sigue a medias» (T-318). */
const releyendo = (topic: string) => `releyendo::${topic}`;

const aNumero = (raw: string | undefined): number => {
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) ? n : 0;
};

export function readCursor(topic: string): number {
  return aNumero(readScoped(storage, base(topic)));
}

/**
 * El canal de contactos sí hereda el cursor viejo: su topic sale de un secreto
 * de la cuenta, así que nunca fue compartido. Releerlo podría re-adoptar la
 * clave de un grupo del que ya se salió.
 */
export function readCursorDeContactos(topic: string, identidadesViejas: readonly string[] = []): number {
  const propio = readScoped(storage, base(topic)) ?? storage.getString(CURSOR_PREFIX + topic);
  if (propio !== undefined) return aNumero(propio);
  // T-353: el buzón de una identidad vieja se retoma donde ella lo dejó.
  return Math.max(0, ...identidadesViejas.map(uid => aNumero(storage.getString(`${base(topic)}::u:${uid}`))));
}

export function writeCursor(topic: string, seq: number): void {
  writeScoped(storage, base(topic), String(seq));
}

/**
 * Vuelve a leer un topic desde cero (restaurar, reingresar, enlazar). Escribe
 * `0` y no borra: la clave es también la marca de «esta cuenta leyó este
 * buzón» que mira `remitenteAExcluir` (T-343).
 */
export function reiniciarCursor(topic: string): void {
  writeScoped(storage, base(topic), '0');
  storage.delete(CURSOR_PREFIX + topic);
}

/**
 * T-318 (SYN-4): leer desde cero incluye lo propio, porque lo que este aparato
 * publicó puede ser lo único que queda de ello (respaldo restaurado). La marca
 * persiste: si el buzón se lee en tandas, las siguientes también lo incluyen.
 */
export function empezarRelectura(topic: string): void {
  if (readCursor(topic) === 0) writeScoped(storage, releyendo(topic), '1');
}

export function terminarRelectura(topic: string): void {
  deleteScoped(storage, releyendo(topic));
}

/**
 * Olvida el cursor de un topic (T-074). Se llama al purgar el buzón de una
 * cuenta que se borra: sin esto queda un puntero a un grupo cuya clave ya no
 * está. No es un defecto —una relectura desde 0 es idempotente— pero es basura.
 */
export function olvidarCursor(topic: string): void {
  deleteScoped(storage, base(topic));
  terminarRelectura(topic);
  storage.delete(CURSOR_PREFIX + topic);
}

/**
 * Remitente a excluir al leer un grupo: este aparato, para no bajar lo propio.
 * Salvo que OTRA cuenta de este teléfono también lo haya leído (tiene cursor):
 * lo que ella publicó salió con el mismo `device_id` y acá hay que recibirlo.
 * El identificador con el que se publica no cambia (compactación y prendas).
 * Tampoco se excluye nada mientras se relee desde cero (T-318).
 */
export function remitenteAExcluir(topic: string, propio: string): string | undefined {
  if (readCursor(topic) === 0 || readScoped(storage, releyendo(topic))) return undefined;
  const prefijo = `${base(topic)}::u:`;
  const mio = prefijo + activeUserId();
  const compartido = storage.getAllKeys().some(k => k.startsWith(prefijo) && k !== mio);
  return compartido ? undefined : propio;
}

/** Id estable de este dispositivo, para no reprocesar lo propio. */
export function deviceId(): string {
  const existing = storage.getString('device_id');
  if (existing) return existing;
  const id = `d_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  storage.set('device_id', id);
  return id;
}

/**
 * T-250: este aparato resultó ser un clon/restauración de otro. Se descarta el
 * `device_id` heredado (devuelve el nuevo) y TODOS los cursores: apuntaban a
 * una cola leída por el aparato original; releer desde 0 es idempotente.
 */
export function reiniciarEstadoDeAparato(): string {
  storage.delete('device_id');
  for (const k of storage.getAllKeys()) {
    if (k.startsWith(CURSOR_PREFIX)) storage.delete(k);
  }
  return deviceId();
}

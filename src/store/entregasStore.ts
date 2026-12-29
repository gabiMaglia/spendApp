import { sha256 } from '@noble/hashes/sha2.js';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped } from '@/src/store/userScope';
import { toHex, utf8Bytes } from '@/src/sync/nucleo/hexBytes';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';

/**
 * A quién sumé por link y con qué claves (T-356). Sobrevive al vencimiento de la
 * invitación: mientras `enviada` sea falso el poll reintenta la entrega, y la
 * wrap anotada reconoce a ese mismo teléfono si vuelve con un link nuevo.
 */
export type Entrega = GroupInvite & {
  userId: string;
  wrapPublicKey: string;
  identityPublicKey: string;
  enviada: boolean;
  /** Huella de la clave de grupo que salió (T-416). */
  huella?: string;
};

const storage = createSecureStorage('groupkeys');
export const K_ENTREGAS = 'entregas_v1';

/** Sin link, sin identidad o con una clave ilegible no se puede mandar ni reconocer a nadie. */
const sirve = (e: Partial<Entrega> | null): e is Entrega =>
  typeof e?.token === 'string' && typeof e.identityPublicKey === 'string'
  && typeof e.wrapPublicKey === 'string' && /^[0-9a-f]{64}$/i.test(e.wrapPublicKey);

/** T-421: lo dañado se saltea acá, y se va del teléfono en la próxima escritura. */
export function listarEntregas(): Entrega[] {
  const raw = readScoped(storage, K_ENTREGAS);
  if (!raw) return [];
  try { return (JSON.parse(raw) as (Partial<Entrega> | null)[]).filter(sirve); } catch { return []; }
}

const escribir = (todas: Entrega[]) => writeScoped(storage, K_ENTREGAS, JSON.stringify(todas));

type Destino = Pick<Entrega, 'token' | 'wrapPublicKey'>;

/**
 * Lo que identifica una entrega: el link y el teléfono. También al fusionar
 * cuentas (T-420). Tolera un registro dañado: si lanzara, cortaría la fusión.
 */
export const destinoDe = (d: Destino) => `${d.token}|${String(d.wrapPublicKey ?? '').toLowerCase()}`;

const mismoDestino = (a: Destino, b: Destino) => destinoDe(a) === destinoDe(b);

/** Una por invitación y teléfono: la misma persona puede pedir desde dos. */
export function guardarEntrega(entrega: Entrega): void {
  escribir([...listarEntregas().filter(e => !mismoDestino(e, entrega)), entrega]);
}

const huellaDe = (clave: string) => toHex(sha256(utf8Bytes(clave)));

export function marcarEntregada(destino: Destino, clave: string): void {
  escribir(listarEntregas().map(e => (
    mismoDestino(e, destino) ? { ...e, enviada: true, huella: huellaDe(clave) } : e)));
}

/** T-416: ESTA clave ya está en el buzón de esa invitación, para ese teléfono. */
export function yaSalio(destino: Destino, clave: string): boolean {
  const huella = huellaDe(clave);
  return listarEntregas().some(e => e.enviada && e.huella === huella && mismoDestino(e, destino));
}

export function olvidarEntrega(token: string): void {
  escribir(listarEntregas().filter(e => e.token !== token));
}

/** Prueba de posesión ya vista: a esa wrap la clave sólo la abre el mismo teléfono. */
export function yaLeEntregueA(groupId: string, userId: string, wrap: string, identidad: string): boolean {
  return listarEntregas().some(e => e.groupId === groupId && e.userId === userId
    && e.wrapPublicKey.toLowerCase() === wrap.toLowerCase()
    && e.identityPublicKey.toLowerCase() === identidad.toLowerCase());
}

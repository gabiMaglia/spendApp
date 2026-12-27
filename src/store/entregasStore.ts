import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped } from '@/src/store/userScope';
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
};

const storage = createSecureStorage('groupkeys');
export const K_ENTREGAS = 'entregas_v1';

export function listarEntregas(): Entrega[] {
  const raw = readScoped(storage, K_ENTREGAS);
  if (!raw) return [];
  try { return JSON.parse(raw) as Entrega[]; } catch { return []; }
}

const escribir = (todas: Entrega[]) => writeScoped(storage, K_ENTREGAS, JSON.stringify(todas));

/** Una por invitación: es de un solo uso. */
export function guardarEntrega(entrega: Entrega): void {
  escribir([...listarEntregas().filter(e => e.token !== entrega.token), entrega]);
}

export function marcarEntregada(token: string): void {
  escribir(listarEntregas().map(e => (e.token === token ? { ...e, enviada: true } : e)));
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

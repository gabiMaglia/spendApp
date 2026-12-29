import { anotarComprobacion, confiarEnContacto, getPeer } from '@/src/sync/contactos/contactPeers';

/**
 * T-207: el servidor contesta que no tiene anotado a este invitado y la persona
 * elige «Confiar igual». Sin esa respuesta no se le ofrece.
 */
export function confirmarInvitado(userId: string): void {
  const identidad = getPeer(userId)?.identityPublicKey;
  if (identidad) anotarComprobacion(userId, { [identidad]: 'sin_prueba' });
  if (!confiarEnContacto(userId)) throw new Error('no se le puede confiar');
}

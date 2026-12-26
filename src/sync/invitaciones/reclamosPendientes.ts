import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import {
  listPendingJoins, listPendingContactClaims,
  sacarJoinsVencidosSinEnviar, sacarContactosVencidosSinEnviar,
} from '@/src/store/identityStore';
import { publishContactClaim } from '@/src/sync/contactos/contactInviteEngine';
import { announceClaimExpired } from '@/src/services/notifications';
import { listPeers } from '@/src/sync/contactos/contactChannel';
import type { ContactInvite } from '@/src/sync/contactos/contactInvite';
import { publishClaim, reintentarEntregas } from './inviteEngine';
import { fingerprint } from './groupInvite';
import { enPausaPorRitmo } from './enviarUnaVez';

/**
 * Pedidos de ingreso y reclamos de contacto que todavía no salieron (T-316).
 * Lo llama el motor al arrancar y en cada vuelta del poll. Devuelve cuántos
 * salieron ahora, para que el motor se ponga a escuchar la respuesta.
 *
 * Los pendientes son de la cuenta activa (storage scopeado) y se vuelve a
 * mirar quién está antes de cada envío: nada sale con otra cuenta.
 */
export async function reintentarReclamos(deviceId: string): Promise<number> {
  const userId = useAuthStore.getState().currentUser?.id;
  if (!userId) return 0;
  const sigoSiendoYo = () => useAuthStore.getState().currentUser?.id === userId;
  const yaEntre = (groupId: string) => Boolean(useGroupKeyStore.getState().getKey(groupId));

  await reintentarEntregas(deviceId); // T-347: la otra punta, claves que quedaron sin dar
  await avisarVencidos(yaEntre);
  if (enPausaPorRitmo()) return 0;

  let enviados = 0;
  for (const invite of listPendingJoins()) {
    if (!sigoSiendoYo() || enPausaPorRitmo()) return enviados;
    if (invite.claimSentBy === userId || yaEntre(invite.groupId)) continue;
    if (await publishClaim(invite, deviceId)) enviados++;
  }
  for (const invite of listPendingContactClaims()) {
    if (!sigoSiendoYo() || enPausaPorRitmo()) return enviados;
    if (invite.claimSentBy === userId || yaEsContacto(invite)) continue;
    if (await publishContactClaim(invite, deviceId)) enviados++;
  }
  return enviados;
}

/** Nos agregamos por otro camino (p. ej. el QR en persona): el pedido ya no hace falta. */
function yaEsContacto(invite: ContactInvite): boolean {
  return Object.values(listPeers()).some(p =>
    p.wrapPublicKey?.toLowerCase() === invite.inviterWrapPublicKey.toLowerCase()
    || (!!p.identityPublicKey && fingerprint(p.identityPublicKey).toLowerCase() === invite.inviterFingerprint.toLowerCase()));
}

/** Venció sin haber salido nunca: ya no se reintenta y hay que pedir otro link. */
async function avisarVencidos(yaEntre: (groupId: string) => boolean): Promise<void> {
  for (const i of sacarJoinsVencidosSinEnviar()) {
    if (!yaEntre(i.groupId)) await announceClaimExpired('grupo', i.groupId, i.groupName, i.token);
  }
  for (const i of sacarContactosVencidosSinEnviar()) {
    if (!yaEsContacto(i)) await announceClaimExpired('contacto', '', i.fromName, i.token);
  }
}

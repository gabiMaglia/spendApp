import { useGroupKeyStore, groupKeyBytes } from '@/src/store/groupKeyStore';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { deriveContactTopic, listPeers } from '@/src/sync/contactos/contactChannel';
import { deriveInviteTopic } from '@/src/sync/invitaciones/groupInvite';
import { deriveAvatarTopic } from '@/src/sync/adaptadores/hushsplit/avatarTopic';
import { deriveContactInviteTopic } from '@/src/sync/contactos/contactInvite';
import { digestOfJson } from '@/src/sync/nucleo/manifest';
import { avatarValido } from '@/src/services/avatarSize';
import { topicsPublicadosPor } from '@/src/sync/adaptadores/supabase/topicsPublicados';
import { tokensDeInvitacionGuardados, tokensDeContactoGuardados } from '@/src/store/identityStore';
import { esYo } from '@/src/store/identityAlias';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';

/**
 * Los topics del buzón donde este aparato dejó sobres (T-074 §3.4, T-314).
 *
 * Dos fuentes, a propósito: lo que se puede DERIVAR de lo guardado (cubre lo
 * publicado antes de existir el registro) y el registro de lo publicado, que
 * cubre lo que ya no se puede derivar — ingresos completados, fotos anteriores,
 * contactos quitados.
 *
 *  - grupos: un topic por clave, más el de la foto propia en ese grupo (ADR-007);
 *  - contactos: mis sobres están en el buzón del OTRO, uno por peer;
 *  - invitaciones de grupo y de contacto, emitidas y reclamadas, por token.
 *
 * ⚠️ Con dos cuentas enlazadas, la prenda es del aparato: purgar un topic
 * compartido se lleva también lo que publicó la otra desde acá.
 *
 * Se llama ANTES de borrar nada: las claves de las que salen estos topics son
 * justamente lo que el borrado destruye. Devuelve una lista sin repetidos, y
 * nunca lanza: un topic que no se puede derivar se omite.
 */
export async function topicsDeLaCuenta(): Promise<string[]> {
  const topics = new Set<string>();
  const agregar = async (derivar: () => Promise<string>) => {
    try { topics.add(await derivar()); } catch { /* un topic que no deriva no frena el borrado */ }
  };
  const yo = useAuthStore.getState().currentUser;

  // El `avatarDigest` propio normalmente NO se guarda (sólo viaja en el sobre
  // armado): se calcula de la foto, igual que al publicarla.
  const propio = yo ? useUserStore.getState().getUserById(yo.id) : undefined;
  const digests = new Set<string>(propio?.avatarDigest ? [propio.avatarDigest] : []);
  for (const foto of [yo?.avatar, propio?.avatar]) {
    if (!avatarValido(foto)) continue;
    try { digests.add(await digestOfJson(foto)); } catch { /* idem */ }
  }

  for (const record of useGroupKeyStore.getState().keys) {
    const key = groupKeyBytes(record.groupId);
    // `groupKeyBytes` devuelve un array VACÍO si la clave está en blanco
    // (`fromHex('')`), y eso es truthy: sin mirar el largo se derivaría un topic
    // a partir de nada, al que nadie publicó nunca.
    if (!key || key.length === 0) continue;
    await agregar(() => deriveTopic(key, record.epoch));
    for (const digest of digests) await agregar(() => deriveAvatarTopic(key, yo!.id, digest));
  }

  for (const peer of Object.values(listPeers())) {
    if (peer?.secret) await agregar(() => deriveContactTopic(peer.secret));
  }
  for (const token of tokensDeInvitacionGuardados()) {
    if (token) await agregar(() => deriveInviteTopic(token));
  }
  for (const token of tokensDeContactoGuardados()) {
    if (token) await agregar(() => deriveContactInviteTopic(token));
  }
  if (yo) for (const t of topicsPublicadosPor(uid => uid === yo.id || esYo(uid))) topics.add(t);

  return [...topics];
}

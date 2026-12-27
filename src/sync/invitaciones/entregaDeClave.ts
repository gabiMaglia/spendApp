import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { ensureIdentity, ensureWrapKeypair } from '@/src/store/identityStore';
import { esYo } from '@/src/store/identityAlias';
import { listarEntregas, marcarEntregada, olvidarEntrega, type Entrega } from '@/src/store/entregasStore';
import { publishNow } from '@/src/sync/motor/agendaDePublicacion';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { withTimeout } from '@/src/utils/withTimeout';
import { deriveInviteTopic, sealGrant, wrapGroupKey } from './groupInvite';
import { anotarFrenoPorRitmo, enPausaPorRitmo } from './enviarUnaVez';

const ENTREGA_TIMEOUT_MS = 8_000;

/** Publica el grupo y le manda la clave. Si no sale, queda anotada como pendiente. */
export async function entregarClave(entrega: Entrega, deviceId: string): Promise<void> {
  const cuenta = useAuthStore.getState().currentUser?.id;
  // Las entregas son por cuenta: con otra activa no se manda ni se anota nada.
  const sigoSiendoYo = () => useAuthStore.getState().currentUser?.id === cuenta;

  // Primero el estado del grupo, después la llave para leerlo. Al revés, el
  // invitado abriría un buzón vacío y se quedaría sin grupo.
  // Sólo `pending_drain` retiene la clave (un respaldo restaurado recién); otro
  // fallo, de red o de cuota, lo reintenta la cola de publicación.
  const publicado = await publishNow(entrega.groupId);
  if (!publicado.ok && publicado.reason === 'pending_drain') return;

  const record = useGroupKeyStore.getState().getKey(entrega.groupId);
  if (!record || !sigoSiendoYo()) return;
  const wrap = ensureWrapKeypair();
  const identity = ensureIdentity();

  const sealed = await sealGrant(entrega.token, {
    groupId: entrega.groupId,
    forUserId: entrega.userId,
    wrappedKey: wrapGroupKey(record.key, entrega.wrapPublicKey, wrap.privateKey),
    senderWrapPublicKey: wrap.publicKey,
    grantedByIdentity: identity.publicKey,
    epoch: record.epoch,
    grantedAt: Date.now(),
  }, identity.privateKey);

  const r = await sendEnvelope(await deriveInviteTopic(entrega.token), sealed, deviceId);
  if (!sigoSiendoYo()) return;
  if (r.ok) marcarEntregada(entrega.token);
  else if (r.reason === 'rate_limited') anotarFrenoPorRitmo();
}

/**
 * T-356: las claves de gente ya sumada que no salieron. La invitación pudo
 * vencer (el alta se hizo a tiempo); lo que las cancela es que esa persona o yo
 * ya no estemos, o que el grupo se borre o se traspase.
 */
export async function reintentarPendientes(deviceId: string): Promise<void> {
  for (const entrega of listarEntregas().filter(e => !e.enviada)) {
    if (enPausaPorRitmo()) return;
    const { groupId } = entrega;
    if (!useGroupKeyStore.getState().getKey(groupId)) continue;
    // Con un respaldo recién restaurado, primero se lee qué pasó después.
    if (estaPendienteDeDrenaje(groupId)) {
      await drainNow(groupId);
      if (estaPendienteDeDrenaje(groupId)) continue;
    }
    const group = useGroupStore.getState().getById(groupId);
    if (!group || group.isDeleted || group.supersededByGroupId
      || !group.memberIds.some(esYo) || !group.memberIds.includes(entrega.userId)) {
      olvidarEntrega(entrega.token);
      continue;
    }
    await withTimeout(entregarClave(entrega, deviceId), ENTREGA_TIMEOUT_MS, undefined);
  }
}

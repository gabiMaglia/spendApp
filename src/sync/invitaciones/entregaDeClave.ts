import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { ensureIdentity, ensureWrapKeypair } from '@/src/store/identityStore';
import { esYo } from '@/src/store/identityAlias';
import { listarEntregas, marcarEntregada, olvidarEntrega, type Entrega } from '@/src/store/entregasStore';
import { syncedNow } from '@/src/utils/syncedClock';
import { publishNow } from '@/src/sync/motor/agendaDePublicacion';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { withTimeout } from '@/src/utils/withTimeout';
import { BUZON_TTL_MS, deriveInviteTopic, sealGrant, wrapGroupKey } from './groupInvite';
import { anotarFrenoPorRitmo, enPausaPorRitmo, enviarUnaVez } from './enviarUnaVez';

const ENTREGA_TIMEOUT_MS = 8_000;

/** `true` sólo si el buzón del grupo se leyó recién hasta el final y no quedó nada pendiente. */
async function leerGrupo(groupId: string): Promise<boolean> {
  let leido = false;
  await withTimeout(drainNow(groupId, (ok, alFondo) => { leido = ok && alFondo === true; }), ENTREGA_TIMEOUT_MS, 0);
  return leido && !estaPendienteDeDrenaje(groupId);
}

/**
 * Lee el grupo, publica su estado y manda la clave. Si no sale, queda pendiente.
 * La lectura va siempre primero: al abrir la app la copia local puede no saber
 * todavía que a esa persona la expulsaron desde otro teléfono.
 * `lecturas` junta las de una misma vuelta, una por grupo.
 * T-416: el aviso de un envío puede llegar antes que su respuesta; quien pida
 * la misma entrega mientras tanto comparte ese envío.
 */
export async function entregarClave(
  entrega: Entrega,
  deviceId: string,
  lecturas = new Map<string, Promise<boolean>>(),
): Promise<void> {
  const cuenta = useAuthStore.getState().currentUser?.id;
  const destino = `e:${cuenta}:${entrega.token}:${entrega.wrapPublicKey.toLowerCase()}`;
  await enviarUnaVez(destino, () => mandarClave(entrega, deviceId, lecturas).then(() => true));
}

async function mandarClave(
  entrega: Entrega,
  deviceId: string,
  lecturas: Map<string, Promise<boolean>>,
): Promise<void> {
  const cuenta = useAuthStore.getState().currentUser?.id;
  // Las entregas son por cuenta: con otra activa no se manda ni se anota nada.
  const sigoSiendoYo = () => useAuthStore.getState().currentUser?.id === cuenta;
  const { groupId } = entrega;
  if (!useGroupKeyStore.getState().getKey(groupId)) return;

  const lectura = lecturas.get(groupId) ?? leerGrupo(groupId);
  lecturas.set(groupId, lectura);
  if (!await lectura || !sigoSiendoYo()) return;

  const group = useGroupStore.getState().getById(groupId);
  if (!group || group.isDeleted || group.supersededByGroupId
    || !group.memberIds.some(esYo) || !group.memberIds.includes(entrega.userId)) {
    olvidarEntrega(entrega.token);
    return;
  }

  // Primero el estado del grupo, después la llave para leerlo. Al revés, el
  // invitado abriría un buzón vacío y se quedaría sin grupo.
  // T-393: sin publicar, quien la recibe lee un estado donde no figura. La
  // entrega queda pendiente y se reintenta en cada vuelta.
  const publicado = await publishNow(groupId);
  if (publicado && !publicado.ok) return;

  const record = useGroupKeyStore.getState().getKey(groupId);
  if (!record || !sigoSiendoYo()) return;
  const wrap = ensureWrapKeypair();
  const identity = ensureIdentity();

  const sealed = await sealGrant(entrega.token, {
    groupId,
    forUserId: entrega.userId,
    wrappedKey: wrapGroupKey(record.key, entrega.wrapPublicKey, wrap.privateKey),
    senderWrapPublicKey: wrap.publicKey,
    grantedByIdentity: identity.publicKey,
    epoch: record.epoch,
    // Hora corregida: quien la recibe la compara con las bajas.
    grantedAt: syncedNow(),
  }, identity.privateKey);

  const r = await sendEnvelope(await deriveInviteTopic(entrega.token), sealed, deviceId);
  if (!sigoSiendoYo()) return;
  if (r.ok) marcarEntregada(entrega, record.key);
  else if (r.reason === 'rate_limited') anotarFrenoPorRitmo();
}

/**
 * T-356: las claves de gente ya sumada que no salieron. La invitación pudo
 * vencer (el alta se hizo a tiempo); se cancelan si esa persona o yo ya no
 * estamos, o si el grupo se borra o se traspasa. Se deja de intentar a los 30
 * días; la anotación queda, para reconocerla si vuelve con un link nuevo.
 */
export async function reintentarPendientes(deviceId: string): Promise<void> {
  const cuenta = useAuthStore.getState().currentUser?.id;
  const lecturas = new Map<string, Promise<boolean>>();
  const vigentes = listarEntregas()
    .filter(e => !e.enviada && syncedNow() < e.expiresAt + BUZON_TTL_MS);
  for (const entrega of vigentes) {
    if (enPausaPorRitmo() || useAuthStore.getState().currentUser?.id !== cuenta) return;
    await withTimeout(entregarClave(entrega, deviceId, lecturas), ENTREGA_TIMEOUT_MS, undefined);
  }
}

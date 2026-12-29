import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { findInviteToken, markInviteClaimed } from '@/src/store/identityStore';
import { guardarEntrega, yaLeEntregueA, yaSalio } from '@/src/store/entregasStore';
import { entregarClave } from './entregaDeClave';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { getPeer } from '@/src/sync/contactos/contactChannel';
import { inviteCreadaEn, type GroupInvite, type InviteClaim } from './groupInvite';
import { syncedNow } from '@/src/utils/syncedClock';
import { recordError } from '@/src/services/errorLog';
import { announceInviteFull } from '@/src/services/notifications';
import { admiteUnMiembroMas } from '@/src/sync/nucleo/topes';
import { conAlta } from '@/src/algorithms/roster';

/** Reclamos sin admitir por no haber podido leer el grupo (T-354). En memoria: el arranque reprocesa todo. */
const diferidas = new Map<string, GroupInvite>();
export const entregasDiferidas = (): GroupInvite[] => [...diferidas.values()];

/**
 * Lado del que invita: suma al que reclama y le entrega la clave (T-192:
 * salió de `inviteEngine.ts`, que le pasaba `topic`/`deviceId` — mismo código).
 *
 * Mientras la entrega no haya salido se reintenta cada vez que se ve el
 * reclamo, aunque ya sea miembro. Una vez en el buzón no se repite: el invitado
 * lo lee desde el principio, y el aviso de cada envío nos llega también a
 * nosotros, así que repetirla se disparaba a sí misma sin fin (T-416).
 *
 * Single-use guard (T-096 · ADR-015): Re-lee el campo `claimedBy` persistido
 * antes de admitir. Si ya fue reclamado por otro usuario, rechaza. El mismo
 * usuario puede reintentar (idempotente).
 */
export async function admit(
  claim: InviteClaim,
  invite: GroupInvite,
  deviceId: string,
  myUserId: string,
): Promise<boolean> {
  if (claim.groupId !== invite.groupId || claim.userId === myUserId) return false;

  // Un solo uso (T-096 · ADR-015): el primer reclamo válido consume la
  // invitación para cualquier otra persona. El MISMO reclamante puede seguir
  // reintentando — es lo que ya hace resiliente el reintento existente.
  //
  // Solo quien EMITIÓ la invitación puede admitir reclamos. Quien solo reclama
  // (no tiene record de haber emitido) rechaza automáticamente. Esto previene
  // que un segundo device (claimant en un grupo, nunca inviter) admita claims.
  if (!findInviteToken(invite.groupId, invite.token)) return false; // Este dispositivo no emitió esta invitación — no puede admitir (T-096)

  // T-354: con el buzón sin leer, el grupo local puede ser uno viejo (respaldo
  // restaurado). Escribirle el alta le ganaría por LWW a un renombrado o a un
  // borrado posteriores: se lee ANTES de mirarlo, y si no se puede, no se toca
  // nada y se reintenta.
  // T-382: con un link que nadie canjeó se lee igual: una salida suya sin leer
  // haría que no se le dé de alta y la baja le ganara después.
  const sinCanjear = !findInviteToken(invite.groupId, invite.token)!.claimedBy;
  if (useGroupKeyStore.getState().getKey(claim.groupId)
    && (sinCanjear || estaPendienteDeDrenaje(claim.groupId))) {
    // Hasta el final: lo que no leí puede ser justo su salida (T-356).
    let leido = false;
    await drainNow(claim.groupId, (ok, alFondo) => { leido = ok && alFondo === true; });
    if (!leido || estaPendienteDeDrenaje(claim.groupId)) {
      diferidas.set(invite.token, invite);
      return false;
    }
  }
  diferidas.delete(invite.token);

  // Se relee DESPUÉS de esa espera: otro reclamo pudo consumirla.
  const actual = findInviteToken(invite.groupId, invite.token);
  if (!actual) return false;
  if (actual.claimedBy && actual.claimedBy !== claim.userId) {
    // D3 (T-151): rechazo por seguridad con rastro corto, sin claves completas.
    recordError({ message: 'admit_rechazado: ya_reclamado_por_otro_usuario', fatal: false, screen: 'sync.invite' });
    return false;
  }

  // Sólo puede admitir un miembro vivo que tenga la clave. Un tercero con el
  // link no puede fabricar una entrega válida porque no la tiene.
  const record = useGroupKeyStore.getState().getKey(claim.groupId);
  const group = useGroupStore.getState().getById(claim.groupId);
  // T-357: traspasado, el grupo viejo ya no suma a nadie.
  if (!record || !group || group.isDeleted || group.supersededByGroupId || !group.memberIds.includes(myUserId)) return false;

  // T-354 / T-361: quien quedó afuera (expulsado o salió) no vuelve con un link
  // de antes, usado o no; a los demás les sigue sirviendo. Necesita uno nuevo.
  // La baja y el link van sellados con la hora corregida.
  const baja = group.miembros?.[claim.userId];
  if (baja?.estado === 'out'
    && (actual.claimedBy === claim.userId || baja.at > inviteCreadaEn(invite))) return false;

  /**
   * SEC-06 (T-151): un reclamo a nombre de alguien que YA es miembro no puede
   * ser un ingreso franco — o es esa misma persona (reinstalando, o
   * reintentando porque la entrega anterior no salió), o es alguien
   * usándole el nombre para recibir la clave sin figurar como miembro nuevo
   * ni disparar `joined`.
   *
   * La identidad Ed25519 sola NO prueba nada: es pública, viaja en la tarjeta
   * de contacto (`contactChannel.ts:146`) y en cada registro que esa persona
   * firma (`recordSign.ts:45`), así que cualquiera puede copiarla en su
   * reclamo. Lo que sí prueba algo es hacia DÓNDE se envuelve la clave del
   * grupo: la entrega envuelve hacia `claim.wrapPublicKey` (X25519,
   * `wrapGroupKey` más abajo), y sólo quien tiene la PRIVADA correspondiente
   * puede abrirla. Por eso se exige que TANTO `wrapPublicKey` como
   * `identityPublicKey` coincidan con las que ya teníamos pinneadas para ese
   * id (`getPeer`, que guarda `wrapPublicKey` desde el intercambio de
   * contacto — `contactChannel.ts:115`): aunque Mallory copie las dos claves
   * públicas de Beto, la única forma de que EL RECLAMO pase este chequeo con
   * la wrap real de Beto es que la clave salga envuelta hacia esa wrap — y
   * ahí sólo Beto, dueño de la privada, puede abrirla. Es prueba de posesión
   * implícita, sin tocar el protocolo de claim (no se firma).
   *
   * Excepción: el MISMO reclamante reintentando. Si la entrega anterior no
   * salió (sin red, por ejemplo) el invitado ya quedó sumado a `memberIds`
   * sin estar pinneado en ningún lado — no hay pinned que pueda coincidir, y
   * sin esta excepción quedaría bloqueado para siempre (D2 del verificador).
   * `claimedWrapKey` (guardado en el primer reclamo, T-151) identifica a ese
   * mismo reclamante: mismo `userId` Y misma wrap que la primera vez. Otra
   * wrap con el mismo `userId` no es él — es alguien más con el link
   * reclamando "como" el invitado tras su primer canje, y se rechaza igual
   * que cualquier otro miembro no pinneado.
   */
  if (group.memberIds.includes(claim.userId)) {
    const esReintentoDelMismoReclamante =
      actual.claimedBy === claim.userId &&
      actual.claimedWrapKey !== undefined &&
      actual.claimedWrapKey.toLowerCase() === claim.wrapPublicKey.toLowerCase();

    // T-356: la wrap a la que ya le entregué por un link vale igual que la
    // pinneada: es quien pidió entonces, con un link nuevo porque no le llegó.
    if (!esReintentoDelMismoReclamante
      && !yaLeEntregueA(group.id, claim.userId, claim.wrapPublicKey, claim.identityPublicKey)) {
      const pinneada = getPeer(claim.userId);
      // T-207: las de alguien sin comprobar no prueban nada. El reclamo queda en
      // el buzón y se atiende cuando la persona lo confirma.
      const coincide = !!pinneada?.wrapPublicKey && !!pinneada.identityPublicKey
        && !pinneada.porComprobar
        && pinneada.wrapPublicKey.toLowerCase() === claim.wrapPublicKey.toLowerCase()
        && pinneada.identityPublicKey.toLowerCase() === claim.identityPublicKey.toLowerCase();
      if (!coincide) {
        // D3 (T-151): rechazo por seguridad con rastro corto, sin claves completas.
        recordError({ message: 'admit_rechazado: claim_a_nombre_de_miembro_sin_prueba_de_posesion', fatal: false, screen: 'sync.invite' });
        return false;
      }
    }
  }

  // T-150 ronda 2 (D4, verifier): `admit()` es un camino sin UI del lado de
  // quien invita — un grupo nunca debe superar MAX_MIEMBROS tampoco por acá.
  // Sólo aplica si `claim.userId` sería NUEVO: un reintento de alguien que ya
  // es miembro no se bloquea (no suma a nadie). Rechazo total (no se marca
  // canjeado, no se entrega nada), con rastro en el diagnóstico Y un aviso
  // visible en la bandeja de quien invita (T-150 ronda 2/5, ruling del
  // orquestador): el diagnóstico solo no lo ve nadie, y `announceInviteFull`
  // ya dedupe por invitación así que no apila un aviso por reintento.
  if (!group.memberIds.includes(claim.userId) && !admiteUnMiembroMas(group.memberIds)) {
    recordError({ message: 'admit_rechazado: tope_de_miembros', fatal: false, screen: 'sync.invite' });
    void announceInviteFull(group.id, group.name, invite.token);
    return false;
  }

  // Marcar como canjeado en storage si no estaba ya (para robustez entre app closes).
  // `actual` ya está garantizado no-nulo por el `if (!actual) return false` de arriba.
  // Se persiste también la wrap del reclamo (T-151): es lo que permite
  // reconocer al mismo reclamante en un reintento (ver bloque de arriba).
  if (!actual.claimedBy) markInviteClaimed(invite.groupId, invite.token, claim.userId, claim.wrapPublicKey);

  const users = useUserStore.getState();
  if (!users.getUserById(claim.userId)) {
    users.addOrUpdateUser({
      id: claim.userId,
      name: claim.displayName || 'Invitado',
      email: '',
      authProvider: 'google',
      createdAt: Date.now(),
      updatedAt: syncedNow(),
      isDeleted: false,
    });
  }

  if (!group.memberIds.includes(claim.userId)) {
    useGroupStore.getState().updateGroup(group.id, {
      miembros: conAlta(group, claim.userId, syncedNow()).miembros,
    });
  }

  // T-356: se anota antes de intentar; si no sale, el poll la reintenta.
  const entrega = {
    ...invite,
    userId: claim.userId,
    wrapPublicKey: claim.wrapPublicKey,
    identityPublicKey: claim.identityPublicKey,
    enviada: false,
  };
  if (yaSalio(entrega, record.key)) return true;
  guardarEntrega(entrega);
  await entregarClave(entrega, deviceId);
  return true;
}

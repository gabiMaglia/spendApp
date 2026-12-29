import { useSettingsStore } from '@/src/store/settingsStore';
import type { KeyConflictNotice, Notice } from './syncNotices';
import { useNoticeInboxStore } from '@/src/store/noticeInboxStore';
import { yaSeAviso, marcarAvisado } from './noticeDedupe';
import { UMBRAL_RESUMEN } from './resumirAvisos';
import { cargarNotificaciones } from '@/src/services/nativoNotificaciones';
import { textFor, textoResumen } from '@/src/services/textoAvisos';
import { esPush } from '@/src/services/push/esPush';

/** Destino general del tap en un resumen: la pestaña Actividad ya existe. */
export const DESTINO_RESUMEN = '/(tabs)/activity';

/**
 * Entrega de notificaciones locales (T-010).
 *
 * **Locales, nunca push.** No hay Firebase, ni token de dispositivo, ni
 * servidor que sepa qué pasó: el aviso lo dispara ESTE teléfono cuando su
 * propio sync encontró algo. Es la única forma compatible con la premisa del
 * proyecto — el relay ve sobres cifrados, así que no podría redactar un aviso
 * aunque quisiéramos.
 *
 * Todo acá es **best effort**. Si el usuario negó el permiso, si el módulo
 * nativo no está (Expo Go), o si expo-notifications tira, el sync tiene que
 * seguir igual: una notificación que no sale es una molestia, un sync que se
 * cae por una notificación es un bug.
 *
 * La decisión de QUÉ avisar vive en `syncNotices.ts`, que es puro y testeable.
 * Acá sólo se traduce y se entrega.
 */

let handlerInstalado = false;

/**
 * Registra CÓMO se presenta un aviso mientras la app está en primer plano.
 *
 * Sin esto no se ve nada: la doc de Expo SDK 54 es explícita — *"the default
 * behavior when the handler is not set or does not respond in time is not to
 * show the notification"*. El aviso se generaba bien, `scheduleNotificationAsync`
 * devolvía su id, y el sistema lo descartaba sin pintarlo. Era invisible para
 * los tests porque todos miraban la entrega, no la presentación.
 *
 * `shouldShowAlert` está deprecado en SDK 54; lo reemplazan `shouldShowBanner`
 * (el globo que baja) y `shouldShowList` (queda en el centro de notificaciones).
 *
 * `shouldSetBadge: false` a propósito: no hay nada que limpie el número del
 * ícono, así que encenderlo dejaría un badge pegado para siempre. Cuando exista
 * la bandeja de avisos (T-044) el badge pasa a tener dueño y se puede prender.
 *
 * Corre a nivel de módulo desde `app/_layout.tsx`, antes del primer render: si
 * tirara, la app no llegaría a pintar nada. Por eso sin el nativo se va en
 * silencio — la marca queda en `false` porque no hay handler registrado, y
 * decir lo contrario sería mentirle al próximo que lea el flag.
 */
export function installNotificationHandler(): void {
  if (handlerInstalado) return;
  const Notifications = cargarNotificaciones();
  if (!Notifications) return;

  try {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        // T-299: un push remoto en primer plano no se muestra (ADR-018).
        const descartar = esPush(notification);
        return {
          shouldShowBanner: !descartar,
          shouldShowList:   !descartar,
          shouldPlaySound:  !descartar,
          shouldSetBadge:   false,
        };
      },
    });
    handlerInstalado = true;
  } catch {
    // Registrar la presentación es lo último que puede costar el arranque.
  }
}

/** Sólo para tests: permite volver a registrar el handler. */
export function resetNotificationHandler(): void {
  handlerInstalado = false;
}

/** `undefined` = todavía no se preguntó en esta corrida. */
let permiso: boolean | undefined;

/**
 * Pide el permiso una sola vez por corrida.
 *
 * No se pide al arrancar a propósito: un permiso pedido antes de que la app
 * haya hecho algo útil es el que más se niega, y una negativa en iOS es difícil
 * de revertir — hay que ir a Ajustes del sistema. Se pide cuando de verdad hay
 * algo para avisar.
 */
export async function ensurePermission(): Promise<boolean> {
  if (permiso !== undefined) return permiso;
  const Notifications = cargarNotificaciones();
  if (!Notifications) return (permiso = false); // build sin el nativo
  try {
    const actual = await Notifications.getPermissionsAsync();
    permiso = actual.granted
      ? true
      : (await Notifications.requestPermissionsAsync()).granted;
  } catch {
    permiso = false; // sin módulo nativo (Expo Go): no hay nada que entregar
  }
  return permiso;
}

/** Sólo para tests: vuelve a "todavía no se preguntó". */
export function resetPermissionCache(): void {
  permiso = undefined;
}

/** ¿El usuario quiere este tipo de aviso? Cada `kind` tiene su toggle. */
export function isEnabled(notice: Notice): boolean {
  const s = useSettingsStore.getState();
  switch (notice.kind) {
    case 'expenses': return s.notifExpenses;
    // T-186: el toggle era compartido con el pedido de borrado, que se sacó.
    // Se queda con el nombre del setting (se reetiqueta en la UI) porque es
    // el mismo dominio: avisos sobre qué pasó con un gasto ajeno.
    case 'restored': return s.notifDeletions;
    case 'joined':   return s.notifInvites;
    case 'settled':  return s.notifSettlements;
    /**
     * **Sin toggle, a propósito.** «Este grupo dejó de sincronizar» no es una
     * preferencia: es la app admitiendo que dejó de hacer lo suyo, y es el caso
     * donde no saber sale más caro (T-058: el grupo deja de viajar para
     * siempre). Avisa UNA vez por caída —`syncDownNotices` se encarga— así que
     * no puede volverse la clase de ruido que un toggle existe para apagar.
     */
    case 'sync_down': return true;
    /**
     * Sin toggle, por el mismo motivo que `sync_down`: no es una preferencia,
     * es la app avisando que lo que mostrás puede estar mal. Y avisa una sola
     * vez por desvío (`sync/clockNotice.ts`), así que no puede volverse ruido.
     */
    case 'clock_off': return true;
    // T-207: puede ser que el contacto guardado no sea quien dice. Sin toggle.
    case 'contacto_cambio': return true;
    // T-136: es sobre a qué grupo entrás; mismo dominio que `joined`.
    case 'group_key_conflict': return s.notifInvites;
    // T-058: es sobre a qué grupo pertenecés de ahora en más — mismo dominio
    // que `joined`/`group_key_conflict`, no el de gastos ni el de saldos.
    case 'group_replaced': return s.notifInvites;
    // T-150 ronda 2/5: es sobre una invitación, mismo dominio que las de arriba.
    case 'group_invite_full': return s.notifInvites;
    // T-172 (ítem 2): es sobre el mismo ingreso por link, mismo dominio.
    case 'join_claim_stalled': return s.notifInvites;
    // T-172 (ítem 3): es sobre a qué grupo pertenecés de ahora en más, mismo
    // dominio que `group_replaced` (T-058).
    case 'group_traspaso_recurring_blocked': return s.notifInvites;
    // T-194: comentaron un gasto ajeno — mismo dominio que `expenses`, sin
    // sumar un toggle nuevo a Ajustes que el PO no pidió.
    case 'comment': return s.notifExpenses;
  }
}

/**
 * Entrega los avisos que el usuario quiera recibir.
 *
 * Devuelve cuántos salieron — lo usan los tests y sirve para diagnosticar.
 * El permiso se pide UNA vez, y sólo si quedó algún aviso después de filtrar
 * por preferencias: preguntar por un aviso que el usuario ya apagó sería pedir
 * permiso para nada.
 */
export async function deliver(notices: Notice[]): Promise<number> {
  const queridos = notices.filter(isEnabled);
  if (queridos.length === 0) return 0;

  // El módulo ANTES que el permiso: sin el nativo no hay a quién pedírselo, y
  // preguntar primero haría que la ausencia se reportara como una negativa del
  // usuario. Son dos causas distintas de "no salió el aviso".
  const Notifications = cargarNotificaciones();
  if (!Notifications) return 0;
  if (!(await ensurePermission())) return 0;

  // T-295: una ráfaga (p. ej. al volver de background) es UNA notificación;
  // la bandeja ya guardó el detalle en announce().
  if (queridos.length > UMBRAL_RESUMEN) {
    try {
      await Notifications.scheduleNotificationAsync({
        content: { ...textoResumen(queridos), data: { destino: DESTINO_RESUMEN } },
        trigger: null,
      });
      return 1;
    } catch {
      return 0;
    }
  }

  let entregados = 0;
  for (const notice of queridos) {
    try {
      await Notifications.scheduleNotificationAsync({
        content: textFor(notice),
        trigger: null, // ya mismo
      });
      entregados++;
    } catch {
      // Una que falla no puede frenar a las demás ni tirar el sync.
    }
  }
  return entregados;
}

/**
 * Punto único para dar a conocer un aviso: lo REGISTRA en la bandeja y además
 * lo entrega al sistema si el usuario quiere ese tipo de aviso.
 *
 * Los dos pasos están acá y no en cada llamador porque son la misma intención
 * —"pasó algo que el usuario debería saber"— y separarlos invita a que un
 * futuro llamador registre sin avisar, o avise sin registrar.
 *
 * **El toggle gobierna el aviso del sistema, NO la bandeja** (decisión del PO):
 * un aviso con su toggle apagado no vibra pero queda anotado. Perder el
 * registro en silencio es peor que no vibrar — el usuario apagó una molestia,
 * no pidió que le escondamos lo que pasó.
 *
 * Best effort de punta a punta: si la bandeja no puede escribir, el aviso sale
 * igual; ninguna de las dos cosas puede tumbar el sync.
 */
export async function announce(notices: Notice[]): Promise<number> {
  if (notices.length === 0) return 0;
  try {
    useNoticeInboxStore.getState().record(notices);
  } catch {
    // La bandeja es lo secundario: que falle no puede costar el aviso.
  }
  return deliver(notices);
}

/**
 * Anuncia un conflicto de clave **sin apilar** (T-136, spec §4.6).
 *
 * Un atacante reenvía en cada arranque; sin este tope, cada clave nueva de un
 * remitente ya en conflicto sumaría otro aviso. Si ya hay uno SIN LEER de ese
 * grupo no se anuncia nada: la tarjeta relee las ofertas vivas al abrirse.
 */
export async function announceKeyConflict(notice: KeyConflictNotice): Promise<number> {
  const yaHay = useNoticeInboxStore.getState().items.some(i =>
    i.readAt === null
    && i.notice.kind === 'group_key_conflict'
    && i.notice.groupId === notice.groupId);
  if (yaHay) return 0;
  return announce([notice]);
}

/**
 * Avisa a quien invita que un reclamo se rechazó por tope de miembros (T-150
 * ronda 2/5, ruling del orquestador). **Sin apilar por reintento**: `admit()`
 * relee el buzón entero en cada sync mientras la invitación siga viva (T-096,
 * sin cursor) y vuelve a rechazar el mismo reclamo cada vez. A diferencia de
 * `announceKeyConflict` (que sólo evita duplicar mientras el aviso sigue SIN
 * LEER), acá el dedupe es por invitación y para siempre — leído o no —
 * porque «alguien intentó entrar y no entró» es una sola historia, no una
 * por sync.
 *
 * **T-172 (ítem 6): el dedupe vive en `noticeDedupe.ts`, no en los ítems de
 * la bandeja.** Mirar `noticeInboxStore` se rompía si el aviso original se
 * desalojaba de su tope de 200 (T-150 ronda 3 lo documentó como residual
 * aceptado); el dedupe persistido aparte no tiene ese problema.
 */
export async function announceInviteFull(groupId: string, groupName: string, inviteToken: string): Promise<number> {
  const clave = `group_invite_full|${groupId}|${inviteToken}`;
  if (yaSeAviso(clave)) return 0;
  marcarAvisado(clave);
  return announce([{ kind: 'group_invite_full', groupId, groupName, inviteToken }]);
}

/**
 * Avisa al invitado que su reclamo de ingreso nunca cerró (T-172, ítem 2).
 *
 * `processAllInvites` reintenta en silencio en cada sync (apertura, primer
 * plano, cada 15 min): si `admit()` sigue rechazando —identidad no pinneada,
 * tope de miembros, canje de otra persona— el invitado se queda esperando
 * hasta que la invitación expira a las 48hs, sin ningún indicio de que algo
 * anda mal. Se avisa UNA vez por invitación (mismo dedupe persistido que
 * `announceInviteFull`, del otro lado del mismo intercambio) — no hay nada
 * que reintentar más rápido, y repetirlo en cada sync sería la misma clase
 * de ruido que T-150 evitó para quien invita.
 */
export async function announceJoinStalled(groupId: string, groupName: string, inviteToken: string): Promise<number> {
  const clave = `join_claim_stalled|${inviteToken}`;
  if (yaSeAviso(clave)) return 0;
  marcarAvisado(clave);
  return announce([{ kind: 'join_claim_stalled', groupId, groupName, inviteToken }]);
}

/** T-207: una vez por persona y por teléfono (`claves`), aunque la tarjeta vuelva a llegar. */
export async function announceContactoCambio(userId: string, name: string, claves: string): Promise<number> {
  const clave = `contacto_cambio|${userId}|${claves}`;
  if (yaSeAviso(clave)) return 0;
  marcarAvisado(clave);
  return announce([{ kind: 'contacto_cambio', userId, name }]);
}

/** Se escaneó su QR: no queda nada que resolver. */
export function resolverContactoCambio(userId: string): void {
  try {
    useNoticeInboxStore.getState().markReadWhere(i => i.notice.kind === 'contacto_cambio' && i.notice.userId === userId);
  } catch { /* best effort, como el resto */ }
}

/**
 * El pedido venció sin haber salido nunca del teléfono (T-316). Con
 * `'contacto'`, `name` es la persona y no hay grupo.
 */
export async function announceClaimExpired(
  sinEnviar: 'grupo' | 'contacto', groupId: string, name: string, inviteToken: string,
): Promise<number> {
  const clave = `claim_expired|${inviteToken}`;
  if (yaSeAviso(clave)) return 0;
  marcarAvisado(clave);
  return announce([{ kind: 'join_claim_stalled', groupId, groupName: name, inviteToken, sinEnviar }]);
}

/**
 * Retira el aviso de demora si el ingreso terminó completándose (T-172,
 * ítem 2 — ronda 2/5, D1 del verificador). El invariante es que el aviso
 * nunca puede quedar contradiciendo un ingreso exitoso: `redeem()` llama
 * esto en cuanto adopta la clave (o confirma que el ingreso ya estaba
 * cerrado), antes de que el usuario vuelva a mirar la bandeja.
 *
 * No hay un "borrar" en la bandeja (T-044: es historia, no una cola de
 * pendientes) — `markReadWhere` es el mismo mecanismo que ya usa la tarjeta
 * de conflicto de clave para resolverse sola al elegir una oferta
 * (`TabHeader.tsx`). Marcarlo leído es "resuelto" en este vocabulario: deja
 * de contar para el badge y de aparecer como accionable.
 *
 * Best effort, como el resto del módulo: si la bandeja no puede escribir,
 * el ingreso ya se completó igual y no hay nada más crítico que perder acá.
 */
export function resolveJoinStalled(inviteToken: string): void {
  try {
    useNoticeInboxStore.getState().markReadWhere(i =>
      i.notice.kind === 'join_claim_stalled' && i.notice.inviteToken === inviteToken);
  } catch { /* ver comentario de arriba */ }
}

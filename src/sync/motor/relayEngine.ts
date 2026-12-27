import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useAuthStore } from '@/src/store/authStore';
import { hayCuentaPendienteEnServidor } from '@/src/store/deleteJournal';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { subscribeTopic, isRelayConfigured } from '@/src/sync/adaptadores/supabase/relay';
import { ensureRelaySession, haySesionEnCurso, reabrirSesionAnonima } from '@/src/sync/sesion/relaySession';
import type { SessionKind } from '@/src/sync/sesion/relaySession';
import { setUltimaSesionConocida } from '@/src/sync/sesion/sessionStatus';
import { processAllInvites } from '@/src/sync/invitaciones/inviteEngine';
import { processAllContactInvites } from '@/src/sync/contactos/contactInviteEngine';
import { reintentarReclamos } from '@/src/sync/invitaciones/reclamosPendientes';
import { verifyMyKeyRegistered } from '@/src/sync/confianza/deviceKeys';
import { withTimeout } from '@/src/utils/withTimeout';
import { deviceId } from './cursor';
import { marcarCanal, olvidarCanal, startPolling, stopPolling } from './poll';
import { syncableGroupIds, cancelPendingPublishes, reintentarPublicacionesPendientes } from './agendaDePublicacion';
import { drainNow, scheduleDrain, cancelPendingDrains, drainAll } from './agendaDeDrenaje';
import { anunciarMiTarjeta, reenviarClavesDeGrupo, drainContactsNow, entregarAnunciosPendientes } from '@/src/sync/contactos/motorDeContactos';
import { subscribeInvites, subscribeContacts, crearOnInviteNews } from '@/src/sync/invitaciones/suscripciones';
import { vaciarCola } from './relayQueue';
import { renovarSinRomper } from './renovacion';
import { ejecutarGanchoPostSync } from './ganchoPostSync';
import { avisarLectura, avisarInicioDeLectura, olvidarLecturas, registrarRelectura } from './lecturaTerminada';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';

// ── API pública que sigue viviendo en esta ruta (13 importadores + 84 tests que la mockean) ──
export { readCursor, writeCursor, olvidarCursor, deviceId } from './cursor';
export { POLL_OK_MS, POLL_CAIDO_MS, intervaloDePoll } from './poll';
export { PUBLISH_DEBOUNCE_MS, syncableGroupIds, schedulePublish, publishNow, cancelPendingPublishes } from './agendaDePublicacion';
export { DRAIN_DEBOUNCE_MS, drainNow, scheduleDrain, cancelPendingDrains, drainAll } from './agendaDeDrenaje';
export { anunciarMiTarjeta, __resetReenvioClaves, announceGroupToContacts, drainContactsNow } from '@/src/sync/contactos/motorDeContactos';

/**
 * Motor del sync en tiempo real (fachada, T-189). Dirección fija de imports
 * (T-206-A: mudanza a carpetas, mismo orden): fachada (este archivo) →
 * `invitaciones/suscripciones.ts` → `contactos/motorDeContactos.ts` →
 * `motor/agendaDeDrenaje.ts` → `motor/agendaDePublicacion.ts` →
 * `motor/poll.ts`/`motor/cursor.ts`. Ningún módulo de
 * abajo importa uno de arriba; lo único que necesita `startRelay` (definido
 * más abajo, declaración hoisteada) lo recibe como PARÁMETRO de la llamada
 * (`drainContactsNow(startRelay)`, `crearOnInviteNews(startRelay)`) — nunca
 * como estado de módulo (setter). Detalles de diseño en git log previo a
 * T-189 y en los ADR citados función por función en cada módulo.
 */

// --- ciclo de vida -------------------------------------------------------------

let unsubs: (() => void)[] = [];
/** Candado de reentrada: `startRelay` corta TODO al arrancar; si dos
 *  corridas se pisan, la de afuera gana (T-138-bis). */
let arrancando: Promise<void> | null = null;

/** `permitirCaptcha` (default `false`, T-147): sólo `rehydrateForActiveUser`
 *  puede mostrarlo; el resto arranca con el default seguro. */
export function startRelay(permitirCaptcha: boolean = false): Promise<void> {
  if (arrancando) return arrancando;
  arrancando = doStartRelay(permitirCaptcha).finally(() => { arrancando = null; });
  return arrancando;
}

/** T-138-bis: timeout único de punta a punta. */
const STARTUP_TIMEOUT_MS = 20_000;
/** T-147 (D1/D5): sesión vigente al arrancar, comparada en cada vuelta de
 *  `releerTodo` — un canal suscripto sin JWT queda afuera en silencio. */
let kindAlArrancar: SessionKind = 'none';

async function doStartRelay(permitirCaptcha: boolean): Promise<void> {
  stopRelay();
  if (!isRelayConfigured()) { avisarLectura(false); return; }

  // T-309: la lectura cuenta como hecha cuando se leyeron los grupos (la
  // cadena avisa ahí, antes de los ganchos); si nunca llegó —rechazó o se
  // colgó antes— es fallida. `withTimeout` traga el rechazo y devuelve el fallback.
  avisarInicioDeLectura();
  const aviso = { hecho: false };
  await withTimeout(arrancarCadenaDeSync(permitirCaptcha, aviso).then(() => true), STARTUP_TIMEOUT_MS, false);
  startPolling(releerTodo);
  if (!aviso.hecho) avisarLectura(false);
}

/** T-309: con usuario, una sesión del buzón `none` es una lectura que no pudo leer nada. */
function sesionVigente(): boolean {
  return !useAuthStore.getState().currentUser || kindAlArrancar !== 'none';
}

async function arrancarCadenaDeSync(permitirCaptcha: boolean, aviso: { hecho: boolean }): Promise<void> {
  // T-147: sin usuario (login en curso) no hay grupos que sincronizar
  // — abrir sesión (y su captcha) sólo interrumpiría el login. El resto SÍ
  // corre sin usuario (T-096: invitaciones de CONTACTO no dependen de cuenta).
  if (useAuthStore.getState().currentUser) {
    // T-147 (D1): la sesión se garantiza ANTES de cualquier suscripción.
    kindAlArrancar = await ensureRelaySession(permitirCaptcha);
    if (!haySesionEnCurso()) setUltimaSesionConocida(kindAlArrancar); // R4-3
  } else {
    kindAlArrancar = 'none';
  }

  // T-316: lo que quedó sin mandar sale en paralelo, sin retener el arranque
  // (el buzón de cada pendiente se suscribe igual, ya esté mandado o no).
  void reintentarReclamos(deviceId()).catch(() => 0);

  // Invitaciones PRIMERO: una que se complete acá adopta la clave del grupo
  // y recién entonces entra en `syncableGroupIds`.
  const adoptados = await processAllInvites(deviceId()).catch(() => [] as string[]);
  await processAllContactInvites(deviceId()).catch(() => false);

  for (const groupId of syncableGroupIds()) {
    const record = useGroupKeyStore.getState().getKey(groupId);
    if (!record) continue;

    try {
      const topic = await deriveTopic(fromHex(record.key), record.epoch);
      // Fix 1: debounce (`scheduleDrain`) — ADR-007 manda K+1 sobres por
      // publicación. T-158a: se siembra `false` ANTES de que `onStatus`
      // dispare — un canal mudo cuenta como "no confirmado", nunca AUSENTE.
      marcarCanal(topic, false);
      const off = subscribeTopic(topic, () => { scheduleDrain(groupId); }, (ok) => {
        marcarCanal(topic, ok);
      });
      unsubs.push(() => { off(); olvidarCanal(topic); });
    } catch { /* un grupo que falla no debe impedir los demás */ }
  }

  unsubs.push(...await subscribeInvites(invite => { void onInviteNews(invite); }));
  unsubs.push(...await subscribeContacts(() => { void drainContactsNow(startRelay); }));
  await anunciarMiTarjeta();

  void verifyMyKeyRegistered(); // sólo detecta; registrar necesita login (ver deviceKeys)
  await drainContactsNow(startRelay);
  let leido = true; // al arrancar, lo encolado mientras estuvimos afuera
  await drainAll(ok => { leido = ok; });

  // Un grupo recién adoptado se drena explícitamente: el usuario está
  // mirando la pantalla esperando verlo.
  for (const groupId of adoptados) await drainNow(groupId);

  // T-309: grupos leídos. Lo que sigue (reenvío de claves, pendientes, gancho)
  // es trabajo posterior: si falla, la lectura ya se hizo.
  aviso.hecho = true;
  avisarLectura(sesionVigente() && leido);

  await reenviarClavesDeGrupo(adoptados);

  // T-252: lo que quedó sin publicar en la sesión anterior (sin señal, app
  // muerta dentro del debounce). Va DESPUÉS de drenar: guarda de T-089.
  await reintentarPublicacionesPendientes();
  await entregarAnunciosPendientes(); // T-393: ya publicado, ahora las claves
  await renovarSinRomper(); // T-267
  await ejecutarGanchoPostSync();
}

/**
 * Qué hacer en cada vuelta del poll de `./relay/poll.ts` (que sólo sabe
 * CUÁNDO). T-138-bis: mismo timeout total que `doStartRelay`.
 */
async function releerTodo(): Promise<void> {
  // D5: sin usuario no se pide sesión en cada vuelta (evita el captcha cada
  // 20s en login). T-147 (D1/D5): si la sesión cambió desde el arranque,
  // reinicia TODA la cadena — el poll NUNCA puede mostrar captcha.
  avisarInicioDeLectura();
  let sesionOk = true;
  if (useAuthStore.getState().currentUser) {
    let kind: SessionKind;
    try {
      kind = await ensureRelaySession(false);
    } catch {
      avisarLectura(false);
      return;
    }
    if (!haySesionEnCurso()) setUltimaSesionConocida(kind);
    if (kind !== kindAlArrancar) {
      void startRelay(); // ese arranque avisa su propio resultado
      return;
    }
    sesionOk = kind !== 'none';
  }

  let avisada = false;
  await withTimeout((async () => {
    try {
      await drainContactsNow(startRelay);
      let leido = true;
      await drainAll(ok => { leido = ok; });
      await processAllContactInvites(deviceId());
      // T-309: grupos leídos; los ganchos de abajo no cuentan para la lectura.
      avisada = true;
      avisarLectura(sesionOk && leido);
      await reintentarPublicacionesPendientes();
      await entregarAnunciosPendientes(); // T-393
      await renovarSinRomper(); // T-267
      await ejecutarGanchoPostSync();
      // T-316: si salió un pedido, hay un buzón nuevo que escuchar.
      if (await reintentarReclamos(deviceId()) > 0) void startRelay();
    } catch { /* offline: se reintenta en la próxima vuelta */ }
  })(), STARTUP_TIMEOUT_MS, undefined);
  if (!avisada) avisarLectura(false);
}

// T-309: «reintentar» de la campana. Sin buzón configurado no hay qué releer.
registrarRelectura(() => {
  if (!isRelayConfigured()) { avisarLectura(false); return; }
  void releerTodo();
});

/** `crearOnInviteNews` recibe `startRelay` por parámetro (declaración
 *  hoisteada) para que `./relay/invitaciones.ts` no importe la fachada. */
const onInviteNews = crearOnInviteNews(startRelay);

export function stopRelay(): void {
  for (const off of unsubs) { try { off(); } catch { /* ya cortado */ } }
  unsubs = [];
  stopPolling();
  cancelPendingDrains(); // sin esto, un drenaje agendado dispararía contra un grupo ya no activo
}

/** Cambio de cuenta / logout (T-147-b), ANTES de `rehydrateForActiveUser`:
 *  corta el motor, cancela publicaciones debounced, vacía `relayQueue` y
 *  fuerza el cierre de la sesión del buzón — nada diferido de la cuenta
 *  anterior sigue saliendo.
 *
 *  T-269: si la cuenta que se va quedó pendiente de borrar en el servidor, la
 *  sesión NO se cierra — `delete_my_account` identifica por `auth.uid()` y el
 *  reintento al arrancar la necesita. Se cierra cuando ese reintento borra la
 *  cuenta (`resumePendingDeletion`), o la pisa el próximo login. */
export function reiniciarSyncPorCambioDeCuenta(): void {
  stopRelay();
  cancelPendingPublishes();
  vaciarCola();
  olvidarLecturas();
  useNovedadesEnCamino.getState().reiniciar(); // T-309: no arrastrar la búsqueda de la cuenta anterior
  // T-314: se conserva sólo mientras no entre nadie; otra persona no la hereda.
  if (hayCuentaPendienteEnServidor() && !useAuthStore.getState().currentUser) return;
  void reabrirSesionAnonima();
}

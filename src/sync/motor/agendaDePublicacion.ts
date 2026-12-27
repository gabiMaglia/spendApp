import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { esYo } from '@/src/store/identityAlias';
import { announce } from '@/src/services/notifications';
import { isRelayConfigured } from '@/src/sync/adaptadores/supabase/relay';
import { publishToGroup, type PublishResult } from './relaySync';
import { recordPublish, publishFailures } from './publishHealth';
import { noticeDeCaida } from '@/src/sync/avisos/syncDownNotices';
import { noticeDeReloj } from '@/src/sync/avisos/clockNotice';
import { estaPendienteDeDrenaje } from './pendingDrain';
import { deviceId } from './cursor';
import {
  marcarPublicacionPendiente, limpiarPublicacionPendiente, versionDePublicacion,
  gruposConPublicacionPendiente, estaPublicacionPendiente, marcarSilencio, esSilenciosa, salidasPendientes,
} from './publicacionPendiente';

/**
 * Publicación con debounce (T-189: extraído de `relayEngine.ts`).
 *
 * Publicar va con debounce: cargar un gasto dispara varios cambios de store
 * seguidos; sin agrupar, se manda un sobre por cada uno y se quema la cuota
 * del relay con estados intermedios que nadie va a leer.
 */

/** Ventana de agrupación: suficiente para juntar una edición, imperceptible. */
export const PUBLISH_DEBOUNCE_MS = 1_500;

/**
 * Grupos vivos de los que tenemos clave: los únicos sincronizables.
 *
 * La membresía se pregunta con `esYo()` y no contra el id activo (T-048 · D-4):
 * un grupo heredado de una cuenta absorbida nombra a su dueño con la identidad
 * VIEJA en `memberIds`, y ese roster no se reescribe nunca (D-6). Sin esto, esos
 * grupos **dejaban de sincronizar aunque tuviéramos su clave** — el usuario los
 * veía quietos, sin un solo mensaje de error.
 *
 * Lo que se PUBLICA sigue saliendo con los ids tal cual están guardados: acá
 * sólo se decide a qué buzones suscribirse.
 */
export function syncableGroupIds(): string[] {
  const userId = useAuthStore.getState().currentUser?.id;
  if (!userId) return [];

  const conClave = new Set(useGroupKeyStore.getState().keys.map(k => k.groupId));
  return useGroupStore.getState().groups
    .filter(g => !g.isDeleted && g.memberIds.some(esYo) && conClave.has(g.id))
    .map(g => g.id);
}

/**
 * T-392: los que ya no sincronizo (borrados, o salí) pero tienen algo por
 * contar y la compuerta de T-089 lo traba. Se leen hasta destrabarlos; sin
 * marca o sin nada pendiente, dejan de leerse.
 */
export function gruposTrabados(): string[] {
  const sincronizables = new Set(syncableGroupIds());
  const porContar = new Set([...salidasPendientes(), ...gruposConPublicacionPendiente()]);
  return [...porContar].filter(id => !sincronizables.has(id) && estaPendienteDeDrenaje(id)
    && useGroupStore.getState().groups.some(g => g.id === id)
    && Boolean(useGroupKeyStore.getState().getKey(id)));
}

const pendientes = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Publica el estado del grupo, agrupando ráfagas de cambios.
 * Llamarla muchas veces seguidas produce UN solo envío.
 */
export function schedulePublish(
  groupId: string, delay = PUBLISH_DEBOUNCE_MS, opts: { silenciosa?: boolean } = {},
): void {
  if (!isRelayConfigured()) return;

  // Silenciosa (T-299) sólo si no hay ya algo normal esperando: perder un
  // timbre real es peor que sonar uno de más.
  if (!opts.silenciosa) marcarSilencio(groupId, false);
  else if (!estaPublicacionPendiente(groupId)) marcarSilencio(groupId, true);

  // T-252: la marca se pone ANTES del debounce. Si la app muere dentro de la
  // ventana, el próximo arranque ve la marca y publica.
  marcarPublicacionPendiente(groupId);

  const anterior = pendientes.get(groupId);
  if (anterior) clearTimeout(anterior);

  pendientes.set(groupId, setTimeout(() => {
    pendientes.delete(groupId);
    void publishNow(groupId);
  }, delay));
}

/**
 * `forzar` existe para UN caso y hay que decir cuál: el aviso de cuenta borrada
 * de T-074 (`src/services/deleteAccount.ts`). Bloquearlo dejaría el nombre y la
 * foto de la persona en el teléfono de todos **para siempre**, que es peor que
 * el riesgo que la guarda evita. **Riesgo aceptado y escrito**: ese envío puede
 * republicar estado viejo de un grupo que este teléfono nunca drenó.
 */
export async function publishNow(
  groupId: string, opts: { forzar?: boolean; notificar?: boolean } = {},
): Promise<PublishResult> {
  const userId = useAuthStore.getState().currentUser?.id;
  if (!userId) return { ok: false, reason: 'not_configured' };

  // T-252: «hay cambios sin publicar» desde acá hasta un ok. Cubre también a los
  // llamadores directos que no pasan por `schedulePublish`.
  if (opts.notificar === false && !estaPublicacionPendiente(groupId)) marcarSilencio(groupId, true);
  marcarPublicacionPendiente(groupId);
  const version = versionDePublicacion(groupId);

  /**
   * **La guarda de T-089, y va acá y no en `schedulePublish`.** `publishNow` es
   * el embudo real: `schedulePublish` es sólo su debounce, y hay dos llamadores
   * directos más (`announceGroupToContacts` y el aviso de T-074) que se
   * saltearían una guarda puesta más arriba.
   *
   * T-252: la marca de publicación queda puesta; cuando el drenaje termina,
   * `drainNow` publica (`agendaDeDrenaje`).
   */
  if (!opts.forzar && estaPendienteDeDrenaje(groupId)) {
    const r: PublishResult = { ok: false, reason: 'pending_drain' };
    recordPublish(groupId, r);
    return r;
  }

  // Un fallo de red no puede romper la app. NO se pierde: la marca persistente
  // de T-252 hace que el arranque, el poll y la vuelta a primer plano lo
  // reintenten (`reintentarPublicacionesPendientes`). Además SE ANOTA: tragárselo
  // sin rastro produjo dos veces «no me llega nada» sin nada que mirar.
  enVuelo.add(groupId);
  let result: PublishResult;
  try {
    result = await publishToGroup(groupId, userId, deviceId(), {
      notificar: opts.notificar ?? !esSilenciosa(groupId), forzar: opts.forzar,
    });
  } catch (e) {
    result = { ok: false, reason: 'network', detail: String(e) };
  } finally {
    enVuelo.delete(groupId);
  }

  // T-343: con otra cuenta activa las marcas son las suyas. La de quien publicó
  // queda puesta y se reintenta cuando vuelva a entrar.
  if (useAuthStore.getState().currentUser?.id !== userId) return result;

  if (result.ok) {
    // Sólo baja si nadie marcó de nuevo mientras volaba (lo nuevo no iba en este sobre).
    limpiarPublicacionPendiente(groupId, version);
    backoff.delete(groupId);
  } else {
    anotarFallo(groupId, result);
  }

  recordPublish(groupId, result);
  void avisarSiDejoDeSincronizar(groupId, result);
  void avisarSiElRelojEstaMal();
  return result;
}

// ── reintento (T-252) ───────────────────────────────────────────────────────

const enVuelo = new Set<string>();
const backoff = new Map<string, { fallos: number; hasta: number }>();

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_TOPE_MS = 10 * 60_000;

/** Fallos que esperar no arregla: se reintentan, pero espaciados al tope. */
function esPermanente(reason: string): boolean {
  return reason === 'too_large' || reason === 'no_key' || reason === 'not_configured';
}

/**
 * `relaySend` clasifica TODO error del servidor como `network` (también RLS o
 * la prenda). Hasta separarlos de verdad, se los reconoce por el texto para no
 * martillar: un rechazo de permisos no se arregla reintentando cada 30 s.
 */
function rechazoDelServidor(detail?: string): boolean {
  return !!detail && /row-level security|permission denied|42501/i.test(detail);
}

function anotarFallo(groupId: string, r: Extract<PublishResult, { ok: false }>): void {
  if (r.reason === 'pending_drain') return; // no es un fallo: se destraba solo
  const fallos = (backoff.get(groupId)?.fallos ?? 0) + 1;
  const espera = esPermanente(r.reason) || rechazoDelServidor(r.detail)
    ? BACKOFF_TOPE_MS
    : Math.min(BACKOFF_BASE_MS * 2 ** (fallos - 1), BACKOFF_TOPE_MS);
  backoff.set(groupId, { fallos, hasta: Date.now() + espera });
}

/** T-054/T-058: anota en la bandeja cuando un grupo dejó de sincronizar. */
async function avisarSiDejoDeSincronizar(groupId: string, result: PublishResult): Promise<void> {
  try {
    const grupo = useGroupStore.getState().groups.find(g => g.id === groupId);
    const aviso = noticeDeCaida(groupId, grupo?.name ?? '', result);
    if (aviso) await announce([aviso]);
  } catch { /* nunca rompe la publicación */ }
}

/** ADR-005/T-054: avisa si el reloj del teléfono está desfasado. */
async function avisarSiElRelojEstaMal(): Promise<void> {
  try {
    const aviso = noticeDeReloj();
    if (aviso) await announce([aviso]);
  } catch { /* nunca rompe la publicación */ }
}

/** Sólo para tests: cancela los envíos pendientes. */
export function cancelPendingPublishes(): void {
  for (const t of pendientes.values()) clearTimeout(t);
  pendientes.clear();
}

/**
 * Publica los grupos con cambios locales sin publicar (T-252). Lo llaman el
 * arranque de la cadena de sync, cada vuelta del poll y la vuelta a primer plano
 * — SIEMPRE después de drenar (guarda T-089).
 *
 * Subsume al viejo reintento de `rate_limited` (verifier D4): ese fallo también
 * deja la marca puesta. Como máximo UN intento por grupo por vuelta, y tras un
 * fallo se espera (backoff exponencial 30 s → 10 min; 10 min fijos para los que
 * esperar no arregla) para no martillar al servidor con un error permanente.
 *
 * Los grupos con envío en debounce o en vuelo se saltean: ya van a publicar.
 */
export async function reintentarPublicacionesPendientes(): Promise<void> {
  const ids = new Set(gruposConPublicacionPendiente());
  for (const f of publishFailures()) if (f.reason === 'rate_limited') ids.add(f.groupId);

  for (const groupId of ids) {
    if (pendientes.has(groupId) || enVuelo.has(groupId)) continue;
    if (Date.now() < (backoff.get(groupId)?.hasta ?? 0)) continue;
    // Un grupo que ya no existe en este teléfono no tiene nada que publicar.
    if (!useGroupStore.getState().groups.some(g => g.id === groupId)) {
      limpiarPublicacionPendiente(groupId);
      continue;
    }
    if (!useGroupKeyStore.getState().getKey(groupId)) continue;
    await publishNow(groupId);
  }
}

/** ¿Ya hay una publicación de este grupo en debounce, en vuelo o en espera por un fallo? (T-267) */
export function publicacionOcupada(groupId: string, ahora: number): boolean {
  return pendientes.has(groupId) || enVuelo.has(groupId) || ahora < (backoff.get(groupId)?.hasta ?? 0);
}

/** Sólo para tests. */
export function __resetReintentos(): void {
  backoff.clear();
  enVuelo.clear();
}

import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useCommentStore } from '@/src/store/commentStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { revisarMisPerfilesViejos } from '@/src/store/misPerfilesViejos';
import { syncedNow } from '@/src/utils/syncedClock';
import { snapshot, noticesFor, type Snapshot } from '@/src/services/syncNotices';
import { announce } from '@/src/services/notifications';
import { esYo } from '@/src/store/identityAlias';
import { miBajaEn } from '@/src/sync/invitaciones/miBaja';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { drainGroup, sigueSiendoLaClave } from './relaySync';
import { limpiarPendienteDeDrenaje, generacionDePendiente, estaPendienteDeDrenaje } from './pendingDrain';
import { estaPublicacionPendiente } from './publicacionPendiente';
import { readCursor, writeCursor, deviceId, empezarRelectura, terminarRelectura } from './cursor';
import { syncableGroupIds, gruposTrabados, publishNow } from './agendaDePublicacion';

/**
 * Drenaje (T-189): `drainNow` de un grupo, su debounce de avisos realtime, y
 * `drainAll`. Vive acá completo (no inyectado desde la fachada): T-189
 * ronda 2 reescribió `syncNotices.test.ts` para que lea ESTE archivo en vez
 * de la fachada — la guarda contra reintroducir la foto ANTES de la bajada
 * (T-158b) sigue el código, no un punto fijo arbitrario.
 */

/**
 * Baja y aplica lo pendiente de un grupo. El cursor se persiste DESPUÉS de
 * aplicar (si muriera antes, esos sobres no se volverían a pedir).
 *
 * `alFondo` es falso si quedó una página o una porción sin aplicar: quien
 * decida algo por lo que NO vio en el buzón tiene que exigirlo (T-356).
 */
export async function drainNow(
  groupId: string,
  alLeer?: (leido: boolean, alFondo?: boolean) => void,
): Promise<number> {
  const userId = useAuthStore.getState().currentUser?.id;
  const record = useGroupKeyStore.getState().getKey(groupId);
  if (!userId || !record) return 0;

  // T-158b: la foto previa se toma PEREZOSAMENTE, sólo si `drainGroup`
  // encuentra algo que aplicar — la mayoría de las vueltas no traen nada.
  let antes: Snapshot | undefined;

  // M3 (verifier, tercera tanda): foto de la generación de "pendiente de
  // drenaje" ANTES de esperar la red — si alguien vuelve a marcar pendiente
  // ESE MISMO grupo mientras este drenaje sigue en vuelo (p. ej. un
  // `applyBackup` concurrente, T-191 hallazgo V1), este drenaje sigue
  // viviendo con datos de ANTES de ese reset: escribir su cursor o limpiar
  // la marca pisaría lo que el reset acaba de poner.
  const generacionAlArrancar = generacionDePendiente(groupId);

  try {
    const topic = await deriveTopic(fromHex(record.key), record.epoch);
    empezarRelectura(topic);
    const r = await drainGroup(groupId, userId, deviceId(), readCursor(topic), {
      antesDeAplicar: () => {
        antes = snapshot(useExpenseStore.getState().expenses, syncedNow(),
          useGroupStore.getState().groups, usePaymentStore.getState().payments,
          useCommentStore.getState().comments);
      },
    });
    if (!r.ok) {
      // Una clave que cambió o que falta no es una lectura fallida.
      if (r.reason !== 'no_key' && r.reason !== 'key_changed') alLeer?.(false);
      return 0;
    }
    // T-315: con otra cuenta activa, cursor y marca se escribirían en la suya.
    if (useAuthStore.getState().currentUser?.id !== userId) return 0;
    alLeer?.(true, r.alFondo);
    // T-136 · D-1: clave cambiada mientras esperaba => cursor del topic viejo.
    if (!sigueSiendoLaClave(groupId, record)) return 0;
    // M3: alguien marcó pendiente este grupo DE NUEVO mientras se esperaba
    // la red — este resultado es de antes de ese reset, se descarta entero
    // (ni cursor ni marca), igual que el chequeo de clave de la línea de
    // arriba.
    if (generacionDePendiente(groupId) !== generacionAlArrancar) return 0;
    // T-146: `drainGroup` no devuelve un cursor por encima de una rebanada fallida.
    flushScopedWrites(); // T-315: datos en disco antes que el cursor
    writeCursor(topic, r.cursor);
    // T-089: sólo se limpia con el buzón leído hasta el final. Alcanza con
    // `alFondo`: lo retenido por dependencia son perfiles y comentarios, y su
    // cupo vive en memoria, así que exigir `completo` trababa para siempre a
    // quien abre y cierra la app.
    if (r.alFondo) {
      terminarRelectura(topic);
      revisarMisPerfilesViejos(groupId); // T-338: con el buzón leído entero
      const estabaTrabado = estaPendienteDeDrenaje(groupId);
      limpiarPendienteDeDrenaje(groupId);
      // T-252: una publicación que `publishNow` cortó por `pending_drain` no se
      // reprograma sola. Ahora que el buzón está leído, sale.
      if (estabaTrabado && estaPublicacionPendiente(groupId)) void publishNow(groupId);
    }
    // T-010: `antes` siempre está seteado si `r.applied > 0` (ver `antesDeAplicar`).
    // T-392: de un grupo que borré o del que salí no se avisa nada.
    if (r.applied > 0 && antes && !yaNoEsMio(groupId)) void avisarDeLoNuevo(antes, userId);
    return r.applied;
  } catch {
    alLeer?.(false);
    return 0; // offline: se reintenta al próximo arranque o aviso
  }
}

/** Borrado, o con mi baja escrita en el roster. */
function yaNoEsMio(groupId: string): boolean {
  const grupo = useGroupStore.getState().getById(groupId);
  return Boolean(grupo?.isDeleted) || (miBajaEn(grupo) > 0 && !grupo!.memberIds.some(esYo));
}

/** T-010: avisa de lo que llegó en esta bajada, sin frenar el sync si falla. */
async function avisarDeLoNuevo(antes: Snapshot, userId: string): Promise<void> {
  try {
    const avisos = noticesFor(antes, useExpenseStore.getState().expenses, useGroupStore.getState().groups,
      userId, syncedNow(), usePaymentStore.getState().payments, useCommentStore.getState().comments);
    if (avisos.length > 0) await announce(avisos);
  } catch { /* nunca rompe el sync */ }
}

/**
 * Ventana de agrupación para el drenaje disparado por avisos realtime
 * (revisión final, Fix 1 — mismo mecanismo que `PUBLISH_DEBOUNCE_MS`).
 *
 * Con ADR-007 una publicación manda K+1 sobres (K rebanadas + 1 manifiesto) en
 * vez de uno solo, y cada INSERT dispara su propio aviso realtime por
 * separado (`subscribeTopic` no los agrupa). Sin debounce, la ráfaga de K+1
 * avisos de una MISMA publicación disparaba K+1 llamadas a `drainNow`
 * superpuestas: cada una avanzaba el cursor persistido, así que para cuando
 * el aviso del sobre de MANIFIESTO llegaba a disparar SU drenaje, las
 * rebanadas de datos casi siempre ya habían sido aplicadas y consumidas por
 * drenajes anteriores de la misma ráfaga. Ese último drenaje veía, en su
 * propio lote, sólo el manifiesto —cero rebanadas de datos—, y el chequeo de
 * gaps de `drainGroup` reportaba TODAS las ckeys declaradas como "faltantes",
 * aunque hubieran llegado bien (sólo que en un drenaje anterior). El gap
 * además quedaba pegado: sólo se limpia cuando manifiesto y rebanadas caen en
 * el MISMO lote de drenaje, algo que con este bug casi nunca pasaba solo.
 *
 * Agrupar los avisos de una misma ráfaga en un solo `drainNow`, disparado
 * recién cuando la ráfaga se aquieta, hace que ese único drenaje vea
 * manifiesto + todas sus rebanadas juntos — exactamente como
 * `publishToGroup` los mandó — y el chequeo de completitud corre sobre el
 * cuadro completo, no sobre un recorte artificial producido por la
 * superposición de drenajes.
 */
export const DRAIN_DEBOUNCE_MS = 1_500;

/**
 * Candado de "ya hay un drenaje disparado por AVISO en vuelo para este
 * grupo" (Fix 1, hallazgo m6 · "amplificación por drenaje concurrente").
 *
 * A propósito NO envuelve `drainNow` en general — sólo el disparo que sale
 * de `scheduleDrain`. `drainNow` tiene llamadores directos e intencionales
 * que necesitan poder correr aunque YA haya un drenaje del mismo grupo en
 * vuelo: el más importante es `elegirClaveDeGrupo` (T-136 · D-1), que
 * adopta una clave nueva y dispara su propio `drainNow` inmediatamente
 * después — con la clave NUEVA — mientras un drenaje anterior (con la
 * clave VIEJA, en disputa) puede seguir esperando su `fetchSince`. Si ese
 * segundo `drainNow` reutilizara la promesa del primero (como hacía una
 * versión anterior de este arreglo, revertida por romper exactamente este
 * caso — ver `drenajeEnVueloTrasElegir.test.ts`), el drenaje con la clave
 * correcta nunca arrancaría de verdad: quedaría pegado esperando a que
 * termine uno que ya no tiene sentido. Este candado sólo cubre la ráfaga de
 * avisos realtime — que sí son intercambiables entre sí (son sólo "algo
 * cambió, andá a mirar") — nunca una invocación explícita del dominio.
 */
const drenajesPorAvisoEnCurso = new Set<string>();
const pendientesDrain = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Dispara el drenaje agendado por `scheduleDrain`. Si ya hay uno de este
 * MISMO origen (aviso realtime) corriendo para el grupo, no arranca uno
 * nuevo — el aviso que lo hubiera disparado ya no aporta nada que el
 * drenaje en curso no vaya a leer de todos modos en su propio `fetchSince`.
 */
function dispararDrainAgendado(groupId: string): void {
  if (drenajesPorAvisoEnCurso.has(groupId)) return;
  drenajesPorAvisoEnCurso.add(groupId);
  void drainNow(groupId).finally(() => {
    drenajesPorAvisoEnCurso.delete(groupId);
  });
}

/**
 * Agenda un drenaje para el grupo, agrupando ráfagas de avisos realtime.
 * Llamarla muchas veces seguidas para el mismo grupo produce UN solo
 * `drainNow` — mismo patrón que `schedulePublish` para publicaciones.
 */
export function scheduleDrain(groupId: string, delay = DRAIN_DEBOUNCE_MS): void {
  const anterior = pendientesDrain.get(groupId);
  if (anterior) clearTimeout(anterior);

  pendientesDrain.set(groupId, setTimeout(() => {
    pendientesDrain.delete(groupId);
    dispararDrainAgendado(groupId);
  }, delay));
}

/** Sólo para tests: cancela los drenajes agendados pendientes. */
export function cancelPendingDrains(): void {
  for (const t of pendientesDrain.values()) clearTimeout(t);
  pendientesDrain.clear();
}

/**
 * Drena todos los grupos sincronizables. Se llama al abrir la app.
 *
 * SYN-6: `alTerminar(false)` sólo si NINGÚN grupo se pudo leer (sin red,
 * buzón caído); uno solo roto no convierte la lectura en fallida.
 */
export async function drainAll(alTerminar?: (leido: boolean) => void): Promise<number> {
  let total = 0;
  let buenas = 0;
  let malas = 0;
  for (const groupId of [...syncableGroupIds(), ...gruposTrabados()]) {
    total += await drainNow(groupId, ok => { if (ok) buenas++; else malas++; });
  }
  alTerminar?.(malas === 0 || buenas > 0);
  return total;
}

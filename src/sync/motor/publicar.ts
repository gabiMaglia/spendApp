import { sealEnvelope, deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { sendEnvelope, deleteMyEnvelopes, type DeleteResult } from '@/src/sync/adaptadores/supabase/relay';
import { groupKeyBytes, useGroupKeyStore } from '@/src/store/groupKeyStore';
import { ensureIdentity } from '@/src/store/identityStore';
import { signEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { recordError } from '@/src/services/errorLog';
import { cederHilo } from '@/src/sync/nucleo/cederHilo';
import { flushScopedWrites, activeUserId } from '@/src/store/userScope';
import { estaPendienteDeDrenaje } from './pendingDrain';
import * as adaptador from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import { publicarPorCubos, type CampoDoc } from '@/src/sync/nucleo/publicarCubos';
import { olvidarTopic as olvidarTopicDelLedger, olvidarCubo } from '@/src/sync/nucleo/sliceLedger';
import { TIMEOUT_ENVIO_MS } from '@/src/sync/nucleo/limites';

/**
 * Publicación por el relay (T-192: salió de `relaySync.ts`).
 *
 * **Por el relay NUNCA viaja una clave de grupo** — si pudiera, sustituiría
 * la propia y leería todo (ADR-003 §1).
 *
 * T-206-A (D2): acá vivía `buildGroupPayload`, una segunda implementación
 * del armado del sobre que `publishToGroup` (más abajo) YA NO usaba —
 * arma directo con `adaptador.armar` + `adaptador.antesDePublicar` dentro de
 * `encolarPorTopic`. Quedó como una función viva sólo para tests (7 archivos,
 * migrados a `adaptador.armar` vía `src/test-utils/armarComoDelta.ts`); se
 * borra por no tener ningún caller de producción.
 */

/**
 * El orden de dependencia (`groups`/`expenses` antes que `users`/`comments`)
 * ya no lo gobierna este tipo: cada campo se publica por su cubo
 * (`publicarCubos.ts`) y la garantía pasó al RECEPTOR (`relay/drenar.ts` +
 * `relay/cierreDeDrenaje.ts`, spec §8 C2). `adaptador.campos` sigue marcando
 * el orden de ENVÍO por defecto, no una garantía.
 */
export type PublishResult =
  | { ok: true; seq: number }
  /**
   * `pending_drain` (T-089): el grupo todavía no drenó su buzón, así que
   * publicar mandaría un estado que puede resucitar lo que el grupo borró
   * mientras este teléfono estuvo afuera. **No es un fallo**: se resuelve solo
   * en cuanto el drenaje termine, y por eso no es bloqueante.
   */
  | { ok: false; reason: 'no_key' | 'too_large' | 'not_configured' | 'network' | 'pending_drain' | 'rate_limited'; detail?: string };

/** Las razones de fallo que de verdad puede devolver `sendEnvelope` — `publicarPorCubos` las pasa tal cual. */
type PublishFailReason = Extract<PublishResult, { ok: false }>['reason'];

/**
 * Timeout del envío individual: un `sendEnvelope` que nunca resuelve no debe
 * dejar la cola de `encolarPorTopic` trabada para siempre (ADR-007 §T-191).
 * T-206-A (D8): `TIMEOUT_ENVIO_MS` en `nucleo/limites.ts`.
 */
export const PUBLICACION_TIMEOUT_MS = TIMEOUT_ENVIO_MS;

/**
 * Cola de promesas por topic — una publicación en vuelo por grupo, la
 * siguiente espera a que la anterior TERMINE antes de arrancar la suya.
 * Mismo patrón que Jazz/CoJSON para serializar escrituras por CoValue
 * (`feedback_jazz_referencia_sync.md`). Sin esto, dos publicaciones
 * concurrentes del mismo topic podían responder en orden invertido y dejar
 * el ledger creyendo publicado el digest más nuevo mientras el buzón
 * compactado se quedaba con el contenido viejo (ADR-007 §T-191). Sólo se
 * encola la fase de ENVÍO — armar el documento no escribe nada compartido y
 * no necesita el turno.
 */
const colaPorTopic = new Map<string, Promise<unknown>>();

/**
 * Envíos individuales que TODAVÍA no se asentaron cuando `enviar` (más abajo)
 * ya devolvió por timeout: el `AbortSignal` cancela casi siempre, pero sin
 * garantía absoluta (ADR-007 §T-191). Mientras una
 * promesa cruda siga sin asentarse, la cola no deja arrancar la SIGUIENTE
 * publicación del mismo topic — si no, un envío tardío podría aterrizar
 * después de uno más nuevo y la compactación se quedaría con el viejo.
 */
const pendientesSinAsentarPorTopic = new Map<string, Promise<unknown>[]>();

function registrarPendienteSinAsentar(topic: string, cruda: Promise<unknown>): void {
  const lista = pendientesSinAsentarPorTopic.get(topic) ?? [];
  lista.push(cruda);
  pendientesSinAsentarPorTopic.set(topic, lista);
}

async function encolarPorTopic<T>(topic: string, tarea: () => Promise<T>): Promise<T> {
  const anterior = colaPorTopic.get(topic) ?? Promise.resolve();
  const propia = anterior.then(tarea, tarea);
  // Nunca deja la cola trabada en un rechazo: el siguiente turno arranca
  // igual. `propia` (no la promesa de encadenamiento) es lo que recibe quien
  // llamó, así que nada de esto oculta un fallo real. El turno se libera
  // recién cuando, ADEMÁS de `propia`, cualquier envío "incierto" por
  // timeout (`registrarPendienteSinAsentar`) se asentó.
  const liberacion = propia.catch(() => undefined).then(async () => {
    const pendientes = pendientesSinAsentarPorTopic.get(topic);
    if (pendientes && pendientes.length > 0) {
      pendientesSinAsentarPorTopic.delete(topic);
      await Promise.allSettled(pendientes);
    }
  });
  colaPorTopic.set(topic, liberacion);
  return propia;
}

/**
 * Publica el estado actual en el buzón del grupo, cifrado. Sin la clave del
 * grupo no se publica nada: mandar en claro "por esta vez" es exactamente
 * cómo se filtran los datos.
 *
 * Arma el `Documento` del grupo (`adaptador.armar` + `antesDePublicar`) y se
 * lo pasa a `publicarPorCubos` (núcleo): corta cada campo en cubos ESTABLES
 * por prefijo de id y sólo manda un cubo si cambió su digest contra el
 * ledger local o venció la ventana de renovación. El manifiesto se manda
 * siempre, al final, con el digest de todos los cubos presentes.
 */
export async function publishToGroup(
  groupId: string,
  currentUserId: string,
  deviceId: string,
  /**
   * `notificar: false` (T-299, ADR-018): publica igual pero el servidor no toca
   * el timbre push. Para backup y borrar cuenta; la renovación ya sale muda
   * porque `publicarPorCubos` no cuenta el reenvío por TTL como cambio.
   */
  opts: { notificar?: boolean; forzar?: boolean } = {},
): Promise<PublishResult> {
  const key = groupKeyBytes(groupId);
  if (!key) return { ok: false, reason: 'no_key' };

  const record = useGroupKeyStore.getState().getKey(groupId)!;
  // T-343: el ledger es de la cuenta que publica. Si cambia en un `await`, no
  // se lee ni se escribe nada en el ámbito de la que entró.
  const cuenta = activeUserId();
  const mismaCuenta = () => activeUserId() === cuenta;
  const almacen: typeof adaptador.almacen = {
    get: k => (mismaCuenta() ? adaptador.almacen.get(k) : undefined),
    set: (k, v) => { if (mismaCuenta()) adaptador.almacen.set(k, v); },
    delete: k => { if (mismaCuenta()) adaptador.almacen.delete(k); },
  };
  const topic = await deriveTopic(key, record.epoch);

  const enviar = async (ckey: string, json: string, notificar: boolean) => {
    const sealed = sealEnvelope(key, json);
    // La firma va POR FUERA del cifrado: autentica quién lo mandó sin exponer
    // nada de lo que va adentro (T-033). Compactable: cada cubo (y el
    // manifiesto) reemplaza al anterior con la misma `ckey` de este
    // dispositivo (T-032 + ADR-007).
    const firmado = signEnvelope(sealed, ensureIdentity().privateKey);
    // `AbortSignal` real + registro en la cola (`registrarPendienteSinAsentar`)
    // para que el SIGUIENTE turno no arranque hasta que esta se asiente —
    // si el pedido viejo aterrizara después de uno más nuevo, la
    // compactación se quedaría con el más viejo (ADR-007 §T-191).
    const controller = new AbortController();
    const cruda = sendEnvelope(topic, firmado, deviceId, true, ckey, controller.signal, notificar);
    registrarPendienteSinAsentar(topic, cruda);

    const TIMEOUT = Symbol('timeout');
    const venciendo = new Promise<typeof TIMEOUT>((resolve) => {
      setTimeout(() => { controller.abort(); resolve(TIMEOUT); }, PUBLICACION_TIMEOUT_MS);
    });

    const resultado = await Promise.race([cruda, venciendo]);
    if (resultado === TIMEOUT) {
      // El envío queda INCIERTO: no se sabe si el servidor llegó a
      // recibirlo antes de que el abort surtiera efecto. Se olvida esta
      // ckey del ledger (no se registró de todos modos, porque nunca hubo
      // confirmación) para que la PRÓXIMA publicación la reenvíe sin
      // confiar en un digest que puede no reflejar lo que de verdad quedó
      // en el buzón.
      olvidarCubo(almacen, topic, deviceId, ckey);
      return { ok: false as const, reason: 'network' as const, detail: 'timeout' };
    }
    return resultado;
  };

  const onExcluidos = (campo: string, excluidos: { id: string }[]) => {
    // Rastro para el diagnóstico (T-150, SEC-07): el registro sigue local,
    // pero no viaja — mandarlo entero rompía la publicación de todos los
    // peers honestos que lo recibieran (`sendEnvelope` rechaza sobres por
    // encima de `MAX_PAYLOAD_BYTES`).
    recordError({
      message: `sync.registro_excluido campo=${campo} ids=${excluidos.slice(0, 5).map(e => e.id).join(',')}`,
      fatal: false, screen: 'sync',
    });
  };

  // `armar`/`antesDePublicar` corren ADENTRO de la tarea encolada, no antes:
  // tomar el estado recién al turno de la cola evita que una llamada vieja
  // pise con un snapshot obsoleto a una más nueva (ADR-007 §T-191).
  const resultado = await encolarPorTopic(topic, async () => {
    // Esperando el turno cambió la cuenta: los stores ya son de otra.
    if (!mismaCuenta()) return { ok: false as const, reason: 'network', detail: 'cambio_de_cuenta' };
    // T-347: mientras esperaba pudo restaurarse un respaldo. La guarda de
    // `publishNow` ya pasó; el documento se arma recién acá.
    if (!opts.forzar && estaPendienteDeDrenaje(groupId)) return { ok: false as const, reason: 'pending_drain' };
    const armado = adaptador.armar(groupId, currentUserId);
    // T-315: lo que se va a dar por publicado tiene que estar ya en disco.
    flushScopedWrites();
    const doc = await adaptador.antesDePublicar(armado, { groupId, deviceId, fromUserId: currentUserId });
    const campos: CampoDoc[] = adaptador.campos.map(campo => ({
      campo,
      registros: (doc[campo] ?? []) as { id: string }[],
    }));

    return publicarPorCubos(
      campos,
      (campo, registros) => adaptador.envolver(campo, registros, currentUserId),
      key,
      almacen,
      topic,
      deviceId,
      Date.now(),
      enviar,
      cederHilo,
      onExcluidos,
      undefined,
      opts.notificar !== false,
    );
  });

  if (!resultado.ok) {
    return { ok: false, reason: resultado.reason as PublishFailReason, detail: resultado.detail };
  }
  return resultado;
}

/**
 * Saca del buzón los sobres que ESTE aparato publicó para el grupo (T-088).
 * Deriva el topic igual que `publishToGroup`. Lo que NO alcanza: los sobres
 * de OTROS miembros (cada uno borra los suyos) ni los de otra instalación de
 * la misma persona — sólo el TTL de 30 días los levanta (ADR-009 §4·A/§10.1).
 * Quien llama (T-074) tiene que purgar el buzón ANTES de destruir la prenda.
 *
 * También olvida el ledger local de cubos de este topic (spec §7/§8 C5(b)):
 * sin esto, tras purgar el buzón el ledger seguiría declarando cubos "ya
 * publicados" sobre un buzón vacío.
 */
export async function deleteMyGroupEnvelopes(
  groupId: string,
): Promise<DeleteResult | { ok: false; reason: 'no_key' }> {
  const key = groupKeyBytes(groupId);
  if (!key) return { ok: false, reason: 'no_key' };

  const record = useGroupKeyStore.getState().getKey(groupId)!;
  const topic = await deriveTopic(key, record.epoch);
  const resultado = await deleteMyEnvelopes(topic);
  olvidarTopicDelLedger(adaptador.almacen, topic);
  return resultado;
}

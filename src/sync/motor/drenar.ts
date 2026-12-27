import type { SyncDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fetchSince } from '@/src/sync/adaptadores/supabase/relay';
import { groupKeyBytes, useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useAuthStore } from '@/src/store/authStore';
import { observeAuthor, RECHAZAR_AUTORES_NO_VERIFICADOS } from '@/src/sync/confianza/authorHealth';
import { refreshPendingAuthors } from '@/src/sync/confianza/authorKeys';
import { digestOfJson, type SliceManifest } from '@/src/sync/nucleo/manifest';
import { registrarFalloDeAplicacion, agotoReintentos, motivo } from '@/src/sync/nucleo/drainFailures';
import { anotarFalla, olvidarFalla, retomarLoAbandonado } from './fallosPersistidos';
import { cederHilo } from '@/src/sync/nucleo/cederHilo';
import * as adaptador from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import { aplicarDeltaAcotado } from '@/src/sync/adaptadores/hushsplit/aplicarAcotado';
import { crearPreparador } from '@/src/sync/adaptadores/hushsplit/prepararAplicacion';
import { DRAIN_FETCH_LIMIT, DRAIN_MAX_PAGES } from './relectura';
import { sigueSiendoLaClave } from './claveVigente';
import { abrirSobre } from '@/src/sync/nucleo/abrirSobre';
import { remitenteAExcluir, readCursor, writeCursor } from './cursor';
import { porRegistrar } from './registroDurable';
import { generacionDePendiente } from './pendingDrain';
import { cursorFinal, completoFinal, clasificarRetenidas, quitarNoResueltas, type Retenida } from '@/src/sync/nucleo/cierreDeDrenaje';
import { chequearManifiestos } from './chequeoManifiesto';
import type { DrainResult, DrainOptions } from '@/src/sync/puertos/puertos';

// T-206-A (D9): acá se re-exportaban también `DRAIN_FETCH_LIMIT`/
// `DRAIN_MAX_PAGES` (`./relectura`) y `sigueSiendoLaClave` (`./claveVigente`)
// — una fachada doble: nadie las importaba de ESTE archivo, sólo
// `relaySync.ts` las tomaba de acá para volver a re-exportarlas. `relaySync.ts`
// pasa a importarlas directo de sus dueños.
// T-206-A (D18): estos tipos vivían en nucleo/drenarTypes.ts, un archivo
// aparte sólo para que este módulo quedara bajo 260 líneas — ahora en
// puertos/puertos.ts, donde tienen sentido propio.
export type { DrainResult, DrainOptions } from '@/src/sync/puertos/puertos';

type Rebanada = { seq: number; ckey?: string; sender: string; delta: SyncDelta; senderKey: string; json: string };

/**
 * Baja lo pendiente del grupo, lo descifra y lo aplica. `skipped` cuenta los
 * sobres que no se pudieron abrir — no es un error, cualquiera puede
 * inyectar basura en un topic conocido.
 *
 * Desde T-146: se pagina hasta una página corta, una rebanada que tira NO se
 * da por leída (el cursor vuelve justo antes, hasta `DRAIN_MAX_REINTENTOS`),
 * y `completo` le dice a `drainNow` si puede limpiar la marca de T-089. El
 * cierre (qué queda retenido, dónde corta el cursor) vive en
 * `cierreDeDrenaje.ts` (núcleo puro, T-192 Task 3).
 */
export async function drainGroup(
  groupId: string,
  currentUserId: string,
  deviceId: string,
  sinceSeq: number,
  opts: DrainOptions = {},
): Promise<DrainResult> {
  const pageLimit = opts.pageLimit ?? DRAIN_FETCH_LIMIT;
  const maxPages = opts.maxPages ?? DRAIN_MAX_PAGES;

  // Foto de la SESIÓN ACTIVA al arrancar — se compara contra sí misma más
  // abajo, justo antes de aplicar: importa si la sesión CAMBIÓ durante el
  // drenaje, no si coincide con `currentUserId`.
  const sesionAlArrancar = useAuthStore.getState().currentUser?.id ?? null;

  const key = groupKeyBytes(groupId);
  if (!key) return { ok: false, reason: 'no_key' };

  const record = useGroupKeyStore.getState().getKey(groupId)!;
  const topic = await deriveTopic(key, record.epoch);

  // SYN-5: cuenta Y clave tienen que seguir siendo las del arranque antes de
  // cada aplicación; con otra cuenta activa, los stores ya son los suyos.
  const vigente = () => (useAuthStore.getState().currentUser?.id ?? null) === sesionAlArrancar
    && sigueSiendoLaClave(groupId, record);
  const cambio = { ok: false, reason: 'key_changed' } as const;
  const excluir = remitenteAExcluir(topic, deviceId);
  // SYN-3: lo aplicado se registra recién con los datos en disco (una vez por página).
  const aplicadas = porRegistrar(topic);
  const preparar = crearPreparador(vigente);

  let cursor = Math.min(sinceSeq, retomarLoAbandonado(topic, seq => writeCursor(topic, Math.min(readCursor(topic), seq))));
  let applied = 0;
  let skipped = 0;
  let completo = false;

  // Lo que el chequeo de manifiesto necesita ver ENTERO, acumulado a través
  // de las páginas: qué rebanadas llegaron de cada remitente y qué
  // manifiestos. Un manifiesto puede caer en una página y sus rebanadas en otra.
  const recibidasPorRemitente = new Map<string, Map<string, string>>();
  const manifiestos: { sender: string; manifest: SliceManifest; senderKey: string; seq: number }[] = [];
  let seLlamoAntesDeAplicar = false;

  // T-191 (spec §8 C2): rebanadas aplicadas con descartes POR DEPENDENCIA —
  // se reintentan al final, cuando `groups`/`expenses` de la misma tanda ya
  // tuvieron chance de llegar por su propio cubo.
  const retenidasPorDependencia: Rebanada[] = [];

  // Un fallo con cupo rompe los DOS loops (`paginas:`) sin retornar: la
  // reaplicación de retenidas SIEMPRE corre antes de devolver (ADR-007 §T-191).
  let salidaTemprana: { cursor: number } | null = null;
  // Distingue el corte de red en página POSTERIOR (no cobra cupo a las
  // retenidas) del tope de páginas (si cobra) — spec §8 C2.
  let corteDeRed = false;

  paginas: for (let pagina = 0; pagina < maxPages; pagina++) {
    const r = await fetchSince(topic, cursor, excluir, pageLimit);
    if (!r.ok) {
      if (pagina === 0) return { ok: false, reason: r.reason, detail: r.detail };
      corteDeRed = true;
      break;
    }

    // T-136 · D-1: la clave cambió mientras se esperaba la red.
    if (!sigueSiendoLaClave(groupId, record)) return { ok: false, reason: 'key_changed' };

    // ADR-007: cada página son DOS pasadas — colección (abrir/clasificar,
    // sin aplicar) y aplicación EN EL MISMO ORDEN de `seq` (load-bearing:
    // `users`/`comments` dependen de `groups`/`expenses` de la MISMA
    // publicación ya aplicados).
    const rebanadas: Rebanada[] = [];

    for (let i = 0; i < r.envelopes.length; i++) {
      // T-157b: cede el hilo ENTRE aperturas — no es síncrono de punta a
      // punta (`observeAuthor` más abajo tiene su propio `await`), por eso
      // el rechequeo de `sigueSiendoLaClave` de abajo no es paranoia.
      if (i > 0) await cederHilo();
      const abierto = abrirSobre(r.envelopes[i]!, key, topic);
      if (abierto.tipo === 'descartado') { skipped++; continue; }
      if (abierto.tipo === 'manifiesto') { manifiestos.push(abierto); continue; }

      rebanadas.push(abierto);
      if (abierto.ckey) {
        let mapa = recibidasPorRemitente.get(abierto.sender);
        if (!mapa) { mapa = new Map(); recibidasPorRemitente.set(abierto.sender, mapa); }
        mapa.set(abierto.ckey, abierto.json);
      }
    }

    // Rechequeo justo antes de aplicar — la colección cedió el hilo varias
    // veces y en ese hueco puede haber pasado un logout o un cambio de
    // clave. Si algo cambió, la página se aborta ENTERA: nada se aplica ni
    // se mueve el cursor.
    if (rebanadas.length > 0 && !vigente()) return cambio;

    // T-158b: la foto previa se toma UNA sola vez, la primera vez que una
    // página trae rebanadas de datos que aplicar.
    if (!seLlamoAntesDeAplicar && rebanadas.length > 0) {
      opts.antesDeAplicar?.();
      seLlamoAntesDeAplicar = true;
    }

    for (const { seq, ckey, sender, delta, senderKey, json } of rebanadas) {
      // TODO lo que puede tirar por esta rebanada —incluida la observación
      // de autoría— pasa por el MISMO camino de `drainFailures` (reintentos
      // + rastro + skip).
      try {
        // 3. Autoría (ADR-004 fase B/T-033): modo AVISO por default, nunca
        // descarta salvo `RECHAZAR_AUTORES_NO_VERIFICADOS` + `clave_desconocida`.
        const veredicto = await observeAuthor(groupId, delta.fromUserId, senderKey);
        if (RECHAZAR_AUTORES_NO_VERIFICADOS && veredicto === 'clave_desconocida') {
          skipped++;
          continue;
        }

        // T-320: cede el hilo mientras verifica. En esa espera pueden cambiar la
        // cuenta, la clave o restaurarse un respaldo (marca el grupo pendiente):
        // se vuelve a preguntar justo antes de aplicar.
        const marca = generacionDePendiente(groupId);
        await preparar(adaptador.acotar(delta, groupId).delta);
        if (!vigente() || generacionDePendiente(groupId) !== marca) return cambio;

        // S3-A1: firma y cifrado sólo prueban quién mandó y que tiene la
        // clave del TOPIC — nunca acotan qué viene adentro.
        const descartes = await aplicarDeltaAcotado(groupId, currentUserId, delta);
        applied++;

        if (descartes.porDependencia > 0) {
          retenidasPorDependencia.push({ seq, ckey, sender, delta, senderKey, json });
        } else {
          olvidarFalla(topic, seq); // retenida sigue sumando: la reaplicación puede lanzar
          if (ckey) aplicadas.anotar(sender, ckey, { digest: await digestOfJson(json), seq, senderKey });
        }
      } catch (e) {
        // TEC-01: con presupuesto, el cursor vuelve justo ANTES de esta rebanada.
        if (!anotarFalla(topic, seq, e)) {
          void refreshPendingAuthors();
          salidaTemprana = { cursor: seq - 1 };
          if (!vigente()) return cambio;
          aplicadas.confirmar();
          break paginas;
        }
        skipped++;
      }
    }

    if (!vigente()) return cambio;
    aplicadas.confirmar();

    cursor = r.cursor;
    // T-147 (D4): página corta = fondo (con o sin `more` del servidor).
    const hayMas = r.more ?? r.envelopes.length >= pageLimit;
    if (!hayMas) { completo = true; break; }
  }

  // V2b (spec §8 C2): reaplicar al final lo que quedó retenido en CUALQUIER
  // página. El cupo se cobra (ajuste A) sólo si este drenaje llegó al fondo
  // o al tope de páginas — nunca en salida temprana o corte de red.
  const debeCobrarCupo = !salidaTemprana && !corteDeRed;
  const resultadosRetenidas: { retenida: Retenida; siguePendiente: boolean; agotada: boolean }[] = [];

  for (const { seq, ckey, sender, delta, senderKey, json } of retenidasPorDependencia) {
    let siguePendiente = false;
    let perdida = false;
    if (!vigente()) return cambio;
    try {
      const descartes = await aplicarDeltaAcotado(groupId, currentUserId, delta);
      if (descartes.porDependencia === 0) {
        olvidarFalla(topic, seq);
        if (ckey) aplicadas.anotar(sender, ckey, { digest: await digestOfJson(json), seq, senderKey });
      } else {
        siguePendiente = true;
        if (debeCobrarCupo) registrarFalloDeAplicacion(topic, seq, motivo('dependencia_pendiente'));
      }
    } catch (e) {
      perdida = anotarFalla(topic, seq, e);
      siguePendiente = true;
    }
    resultadosRetenidas.push({
      retenida: { seq, ckey, sender }, siguePendiente,
      agotada: siguePendiente && (perdida || agotoReintentos(topic, seq)),
    });
  }

  if (!vigente()) return cambio;
  aplicadas.confirmar();

  const { H, noResueltas } = clasificarRetenidas(resultadosRetenidas);
  quitarNoResueltas(recibidasPorRemitente, noResueltas);

  // Manifiesto: se chequea UNA vez, al final, y sólo si se leyó hasta el
  // fondo (`chequearManifiestos`, T-192 Task 4 — spec §7/§8 C5(c)/C6).
  if (completo && manifiestos.length > 0) {
    await chequearManifiestos(
      groupId, currentUserId, excluir, topic, key, record, manifiestos, recibidasPorRemitente, noResueltas, vigente,
    );
  }

  // T-041 · S4: refresco de claves de autor fuera de banda, sin `await`.
  void refreshPendingAuthors();

  if (!vigente()) return cambio;

  const base = salidaTemprana ? salidaTemprana.cursor : cursor;
  return {
    ok: true, applied, skipped,
    cursor: cursorFinal(base, H),
    completo: completoFinal(completo, H),
    // Falso si quedó algo sin leer; lo retenido por dependencia sólo cuenta en `completo`.
    alFondo: completo,
  };
}

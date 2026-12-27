import { readJournal, writeJournal, type DeleteJournal } from '@/src/store/deleteJournal';
import { conservarFinales } from '@/src/store/estadoPorReponer';
import { anotarPurga } from '@/src/store/topicsPurgados';
import { deleteMyAccount, deleteMyEnvelopes, fetchSince, sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { permitirEnvio } from '@/src/sync/adaptadores/supabase/compuerta';
import { olvidarCursor } from '@/src/sync/motor/relayEngine';
import { recordError } from './errorLog';
import { useAuthStore } from '@/src/store/authStore';
import { duenioDeLaSesion, entroDeNuevo } from './sesionDelBorrado';
import { darDeBajaPush } from './push/iniciarPush';
import { isRelayConfigured } from '@/src/sync/adaptadores/supabase/relayClient';
import { signOutOfDirectory } from '@/src/sync/sesion/directoryAuth';

/**
 * Las fases de red del borrado de cuenta (T-074), con su diario: purgar el
 * buzón y borrar la cuenta en el servidor. Salió de `deleteAccount.ts` (tope
 * de 400 líneas) sin cambiar comportamiento; el ORDEN de las fases sigue
 * viviendo allá.
 */

/**
 * Purga los topics del diario y, en los de grupo, publica después el estado
 * final anonimizado (T-314). **Anota después de cada uno**: si la app muere en
 * el medio, lo hecho no se repite.
 *
 * No se purga sin haber podido enviar antes un sobre de datos (T-395). Un topic
 * sale de la lista con la purga y la publicación hechas; ya purgado, el
 * reintento sólo manda lo que falta. La cuota no es una falla: corta la pasada.
 * Sólo tras `DIAS_CON_FALLA` días fallando con red se purga sin haber enviado
 * (T-397): lo prometido sobre nombre y foto pesa más, y se avisa.
 */
export function purgar(diario: DeleteJournal, puedeSeguir = async () => true): Promise<void> {
  // Una sola a la vez por diario: dos corridas publicarían el estado final dos veces.
  const clave = claveDe(diario);
  if (purgaEnCurso(diario)) return enVuelo.get(clave)!.corrida;
  const turno = { desde: Date.now(), corrida: Promise.resolve() };
  // La corrida colgada que vuelve cuando ya la reemplazaron (T-352) no sigue:
  // ni publica ni anota encima de la nueva.
  const vigente = () => enVuelo.get(clave) === turno;
  enVuelo.set(clave, turno);
  turno.corrida = purgarPendientes(diario, puedeSeguir, vigente)
    .finally(() => { if (vigente()) enVuelo.delete(clave); });
  return turno.corrida;
}

/** Pasado esto, una corrida se da por colgada y no frena a la siguiente. */
const CORRIDA_COLGADA_MS = 2 * 60_000;
const enVuelo = new Map<string, { corrida: Promise<void>; desde: number }>();
const claveDe = (d: DeleteJournal) => `${d.accountId}:${d.startedAt}`;

export function purgaEnCurso(diario: DeleteJournal): boolean {
  const previa = enVuelo.get(claveDe(diario));
  return !!previa && Date.now() - previa.desde < CORRIDA_COLGADA_MS;
}

async function purgarPendientes(
  diario: DeleteJournal, puedeSeguir: () => Promise<boolean>, vigente: () => boolean,
): Promise<void> {
  const sigue = async () => (await puedeSeguir()) && vigente();
  diario.frenadoPorCuota = false;
  for (const topic of [...diario.pendientes]) {
    // Entre un topic y otro pudo cancelarse o entrar alguien.
    if (cancelados.has(claveDe(diario))) return;
    // Lo que hay que reponer pide la sesión de quien borró. Lo demás se prueba
    // con la prenda del aparato. Los diarios de 1.0.9 no dicen cuál es cuál.
    const conSesion = !!diario.finales?.[topic] || diario.preparado === undefined;
    if (!(conSesion ? await puedeSeguir() : nadieMas(diario))) continue;
    if (!vigente()) return;

    // Purgar de nuevo lo ya purgado repetiría lo enviado y no terminaría nunca.
    if (!diario.vaciados?.includes(topic)) {
      // Sin estado final no hay con qué reponer: cuenta como una falla más.
      const armado = !diario.sinArmar?.includes(topic);
      // Sin red o sin cuota, purgar le sacaría al grupo lo que nadie leyó (T-395).
      const prueba = armado
        ? await publicar(diario, topic, diario.sinPerfil?.[topic]?.slice(0, 1) ?? [], sigue)
        : 'pendiente';
      if (!vigente()) return;
      if (prueba === 'sin_cuota') { diario.frenadoPorCuota = true; break; }
      if (prueba === 'cortado') continue;
      if (prueba === 'pendiente') {
        await anotarFalla(diario, topic);
        if (!vigente()) return;
        if (!agotado(diario)) { guardar(diario); continue; }
      }

      let r;
      try {
        r = await deleteMyEnvelopes(topic);
      } catch {
        continue;   // se reintenta después
      }
      if (!vigente()) return;
      if (r.ok) {
        anotarPurga(topic);
        diario.vaciados = [...(diario.vaciados ?? []), topic];
        if (prueba !== 'hecho') diario.sinLimpiar = true;
      } else if (r.reason === 'not_configured') {
        // Sin relay configurado no hay nada que purgar y reintentar cada topic es
        // ruido: se corta la fase entera y todo queda pendiente.
        break;
      } else if (r.reason !== 'no_pledge') {
        await anotarFalla(diario, topic);
        guardar(diario);
        continue;
      }
      // `no_pledge`: este aparato no tiene con qué probar que escribió eso
      // (reinstalación, sobres anteriores a T-088). Reintentarlo no lo arregla:
      // lo levanta el TTL de 30 días.
    }

    const envio = await publicar(diario, topic, diario.finales?.[topic] ?? [], sigue,
      () => {
        // La corrida colgada que vuelve no pisa lo que anotó la nueva (T-352).
        if (!vigente()) return;
        diario.finales![topic] = diario.finales![topic]!.slice(1);
        guardar(diario);
      });
    if (!vigente()) return;
    // Con la cuota agotada no se sigue: purgar sin poder reponer deja al grupo sin nada.
    if (envio === 'sin_cuota') { diario.frenadoPorCuota = true; break; }
    if (envio === 'pendiente') await anotarFalla(diario, topic);
    if (envio !== 'hecho') { guardar(diario); continue; }
    if (diario.vaciados?.includes(topic)) diario.purgados += 1;
    quitar(diario, topic);
    guardar(diario);
  }
  guardar(diario);
}

/** `'cortado'`: cambió quién está adentro; no es una falla del envío. */
async function publicar(
  diario: DeleteJournal, topic: string, sobres: string[], puedeSeguir: () => Promise<boolean>,
  alEnviar?: () => void,
): Promise<'hecho' | 'pendiente' | 'sin_cuota' | 'cortado'> {
  for (const sobre of sobres) {
    // Antes de CADA envío: entre uno y otro puede cambiar la sesión.
    if (!(await puedeSeguir())) return 'cortado';
    try {
      // Sin compactar (los pedazos no se reemplazan entre sí) y sin timbre push.
      const r = await permitirEnvio(() => sendEnvelope(topic, sobre, diario.emisor ?? '', false, undefined, undefined, false));
      if (!r.ok && r.reason !== 'too_large') return r.reason === 'rate_limited' ? 'sin_cuota' : 'pendiente';
    } catch {
      return 'pendiente';
    }
    alEnviar?.();
  }
  return 'hecho';
}

/** Días distintos fallando con red a partir de los cuales se deja de esperar. */
export const DIAS_CON_FALLA = 7;

const agotado = (d: DeleteJournal) => (d.diasConFalla?.length ?? 0) >= DIAS_CON_FALLA;

/**
 * Sin red no se gasta plazo: el día sólo cuenta si leer el buzón sí anda. No
 * abrir la app tampoco lo gasta, porque se cuentan días con un intento fallido.
 */
async function anotarFalla(diario: DeleteJournal, topic: string): Promise<void> {
  const dia = Math.floor(Date.now() / 86_400_000);
  if (diario.diasConFalla?.includes(dia)) return;
  try {
    const lectura = await fetchSince(topic, Number.MAX_SAFE_INTEGER);
    if (lectura.ok) diario.diasConFalla = [...(diario.diasConFalla ?? []), dia];
  } catch { /* sin lectura no hay prueba de red: no cuenta */ }
}

function quitar(diario: DeleteJournal, topic: string): void {
  diario.pendientes = diario.pendientes.filter(t => t !== topic);
  delete diario.finales?.[topic];
  delete diario.sinPerfil?.[topic];
  // Es el único momento en que se tiene el topic derivado: el cursor de
  // relectura que quedaría apuntando a un grupo sin clave se va con él.
  try { olvidarCursor(topic); } catch { /* basura, no un defecto */ }
}

const cancelados = new Set<string>();

/** La cuenta volvió a entrar: ninguna corrida en marcha sigue con este diario. */
export function cancelar(diario: DeleteJournal): void {
  cancelados.add(claveDe(diario));
}

/** Sin otra persona adentro (ni la misma, de vuelta). */
function nadieMas(diario: DeleteJournal): boolean {
  const u = useAuthStore.getState().currentUser;
  return !u || (u.id === diario.accountId && !entroDeNuevo(diario));
}

/** Sólo si sigue siendo el diario vigente: cancelado o terminado, no revive. */
export function guardar(diario: DeleteJournal): void {
  try {
    const vigente = readJournal(diario.accountId);
    if (!vigente || claveDe(vigente) !== claveDe(diario)) return;
    // Otro borrado pudo dejarle a éste la prenda mientras corría (T-352).
    if (vigente.ultimaCuenta) diario.ultimaCuenta = true;
    writeJournal(diario);
  } catch { /* … */ }
}

/**
 * Se deja de intentar: lo que quede en el buzón caduca solo a los 30 días. Lo
 * que falte reponer no se tira (T-395).
 */
export function abandonar(diario: DeleteJournal, porque: string): void {
  conservarFinales(diario);
  if (diario.pendientes.some(t => !diario.vaciados?.includes(t))) diario.sinLimpiar = true;
  diario.pendientes = [];
  delete diario.finales;
  delete diario.sinPerfil;
  if (diario.cuentaEnServidor === 'pendiente') diario.cuentaEnServidor = 'abandonada';
  recordError({ message: `borrado de cuenta: ${porque}`, fatal: false });
  guardar(diario);
}

/** ¿Ya no queda nada por reintentar? Ni sobres ni la cuenta en el servidor. */
export function terminado(diario: DeleteJournal): boolean {
  return diario.pendientes.length === 0 && diario.cuentaEnServidor !== 'pendiente';
}

/**
 * Borra la cuenta en el servidor (B-1). Se anota `'pendiente'` ANTES de llamar:
 * si el tiempo se agota o la app muere en el medio, el arranque siguiente
 * reintenta. `not_configured` = no hay buzón, no hay cuenta que borrar. Un
 * «sin sesión» en el reintento significa que el primer intento sí llegó y el
 * usuario ya no existe: también está terminado.
 */
export async function borrarCuentaDelServidor(diario: DeleteJournal): Promise<boolean> {
  diario.cuentaEnServidor = 'pendiente';
  guardar(diario);
  let r;
  try {
    r = await deleteMyAccount();
  } catch {
    return false;
  }
  if (r.ok || r.reason === 'not_configured' || USUARIO_INEXISTENTE.test(r.detail ?? '')) {
    diario.cuentaEnServidor = 'borrada';
    guardar(diario);
    return true;
  }
  // «sin sesión» NO prueba que la cuenta ya no exista (la sesión puede haberla
  // perdido la propia app): sólo una respuesta positiva la da por borrada. Se
  // reintenta con tope y, al agotarlo, se abandona dejando constancia.
  if (r.reason === 'network' && /sin sesión/i.test(r.detail ?? '')) {
    diario.intentosSinSesion = (diario.intentosSinSesion ?? 0) + 1;
    if (diario.intentosSinSesion >= MAX_INTENTOS_SIN_SESION) {
      diario.cuentaEnServidor = 'abandonada';
      recordError({ message: 'delete_my_account: abandonada tras reintentos sin sesión', fatal: false });
      guardar(diario);
      return true;
    }
    guardar(diario);
  }
  return false;
}

const MAX_INTENTOS_SIN_SESION = 5;

/** La respuesta de Auth a un token de un usuario ya borrado (no la de «falta la función»). */
const USUARIO_INEXISTENTE = /user_not_found|user from sub claim in jwt does not exist|user not found/i;

/** Pasado esto, sin la sesión de quien borró, se deja de esperarla. */
export const PLAZO_BORRADO_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Lo que falta en el servidor, sólo con la sesión de quien pidió el borrado.
 * Pasado el plazo se cierra igual: borrando la cuenta si la sesión es la suya,
 * o abandonando si no lo es (nunca a ciegas).
 */
export async function completarEnServidor(diario: DeleteJournal, presupuestoMs: number): Promise<void> {
  const esSuya = async () => (await duenioDeLaSesion(diario)) === 'propia';
  const vencido = Date.now() - diario.startedAt >= PLAZO_BORRADO_MS;
  if (diario.pendientes.length > 0) await purgar(diario, esSuya);
  const duenio = await duenioDeLaSesion(diario);

  if (duenio !== 'propia') {
    // En un diario de una versión anterior no se espera el plazo: la persona cree
    // que ya borró, y su sesión perdida sólo vuelve si entra, que cancela.
    if (duenio === 'ajena' && (vencido || diario.deVersionAnterior)) abandonar(diario, 'sin su sesión');
    return;
  }
  if (diario.cuentaEnServidor !== 'pendiente') return;

  await bajaDePushAntesDeBorrar(presupuestoMs);
  if (!(await borrarCuentaSiToca(diario))) return;
  // Si entró alguien mientras tanto, la sesión que hay ya es la suya.
  if (useAuthStore.getState().currentUser) return;
  try { await signOutOfDirectory(); } catch { /* … */ }
}

/** `true` si la cuenta del servidor quedó resuelta en esta llamada. */
export async function borrarCuentaSiToca(diario: DeleteJournal): Promise<boolean> {
  // Sin relay no hay nada que publicar primero. Lo frenado por cuota siempre espera.
  const esperar = !!diario.frenadoPorCuota || !agotado(diario);
  if (diario.pendientes.length > 0 && esperar && isRelayConfigured()) return false;
  if ((await duenioDeLaSesion(diario)) !== 'propia') return false;
  if (!(await borrarCuentaDelServidor(diario))) return false;
  // Sin relay (sólo builds sin buzón) no hay fallas que contar: vale el plazo.
  const sinBuzon = !isRelayConfigured() && Date.now() - diario.startedAt >= PLAZO_BORRADO_MS;
  if (diario.pendientes.length > 0 && (!esperar || sinBuzon)) abandonar(diario, 'sin poder publicar lo pendiente');
  return true;
}

/**
 * T-299 (ADR-018): `unregister_push` exige sesión y `delete_my_account` la
 * destruye, así que la baja va ANTES. Idempotente (sin registro no toca la red)
 * y con medio presupuesto propio: una baja colgada no frena el borrado.
 */
export function bajaDePushAntesDeBorrar(presupuestoMs: number): Promise<void> {
  return conTimeout(darDeBajaPush(), presupuestoMs / 2);
}

/** El presupuesto de red. Al vencer se sigue: el usuario no espera a internet. */
export function conTimeout(p: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    void p.then(() => { clearTimeout(t); resolve(); })
          .catch(() => { clearTimeout(t); resolve(); });
  });
}

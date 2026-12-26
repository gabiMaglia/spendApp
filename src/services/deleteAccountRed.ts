import { writeJournal, type DeleteJournal } from '@/src/store/deleteJournal';
import { deleteMyAccount, deleteMyEnvelopes, sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { permitirEnvio } from '@/src/sync/adaptadores/supabase/compuerta';
import { olvidarCursor } from '@/src/sync/motor/relayEngine';
import { recordError } from './errorLog';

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
 * El orden es purga y publicación, y un topic sale de la lista sólo con las dos
 * hechas. Cortado en el medio, el buzón queda como lo dejaba la purga sola; el
 * reintento vuelve a purgar (se lleva lo que hubiera salido a medias) y publica.
 */
export async function purgar(diario: DeleteJournal): Promise<void> {
  for (const topic of [...diario.pendientes]) {
    let r;
    try {
      r = await deleteMyEnvelopes(topic);
    } catch {
      continue;   // se reintenta después
    }

    if (r.ok || r.reason === 'no_pledge') {
      // `no_pledge`: este aparato no tiene con qué probar que escribió eso
      // (reinstalación, sobres anteriores a T-088). Reintentarlo no lo arregla:
      // lo levanta el TTL de 30 días.
      const envio = await publicarFinal(diario, topic);
      // Con la cuota agotada no se sigue: purgar sin poder reponer deja al grupo sin nada.
      if (envio === 'sin_cuota') break;
      if (envio === 'pendiente') continue;
      quitar(diario, topic);
      if (r.ok) diario.purgados += 1;
    } else if (r.reason === 'not_configured') {
      // Sin relay configurado no hay nada que purgar y reintentar cada topic es
      // ruido: se corta la fase entera y todo queda pendiente.
      break;
    }
    // 'network' ⇒ queda pendiente y se reintenta al arrancar.

    guardar(diario);
  }
  guardar(diario);
}

async function publicarFinal(diario: DeleteJournal, topic: string): Promise<'hecho' | 'pendiente' | 'sin_cuota'> {
  for (const sobre of diario.finales?.[topic] ?? []) {
    try {
      // Sin compactar (los pedazos no se reemplazan entre sí) y sin timbre push.
      const r = await permitirEnvio(() => sendEnvelope(topic, sobre, diario.emisor ?? '', false, undefined, undefined, false));
      if (r.ok || r.reason === 'too_large') continue;
      return r.reason === 'rate_limited' ? 'sin_cuota' : 'pendiente';
    } catch {
      return 'pendiente';
    }
  }
  return 'hecho';
}

function quitar(diario: DeleteJournal, topic: string): void {
  diario.pendientes = diario.pendientes.filter(t => t !== topic);
  delete diario.finales?.[topic];
  // Es el único momento en que se tiene el topic derivado: el cursor de
  // relectura que quedaría apuntando a un grupo sin clave se va con él.
  try { olvidarCursor(topic); } catch { /* basura, no un defecto */ }
}

function guardar(diario: DeleteJournal): void {
  try { writeJournal(diario); } catch { /* … */ }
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
  if (r.ok || r.reason === 'not_configured') {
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

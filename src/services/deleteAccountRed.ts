import { writeJournal, type DeleteJournal } from '@/src/store/deleteJournal';
import { deleteMyAccount, deleteMyEnvelopes } from '@/src/sync/adaptadores/supabase/relay';
import { olvidarCursor } from '@/src/sync/motor/relayEngine';
import { recordError } from './errorLog';

/**
 * Las fases de red del borrado de cuenta (T-074), con su diario: purgar el
 * buzón y borrar la cuenta en el servidor. Salió de `deleteAccount.ts` (tope
 * de 400 líneas) sin cambiar comportamiento; el ORDEN de las fases sigue
 * viviendo allá.
 */

/**
 * Purga los topics del diario, **anotando después de cada uno**: si la app muere
 * en el medio, lo hecho no se repite.
 */
export async function purgar(diario: DeleteJournal): Promise<void> {
  for (const topic of [...diario.pendientes]) {
    let r;
    try {
      r = await deleteMyEnvelopes(topic);
    } catch {
      continue;   // se reintenta después
    }

    if (r.ok) {
      quitar(diario, topic);
      diario.purgados += 1;
    } else if (r.reason === 'no_pledge') {
      // Este aparato no tiene con qué probar que escribió eso — reinstalación,
      // o sobres anteriores a T-088. Reintentarlo NO lo va a arreglar nunca:
      // sale de la lista y lo levanta el TTL de 30 días.
      quitar(diario, topic);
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

function quitar(diario: DeleteJournal, topic: string): void {
  diario.pendientes = diario.pendientes.filter(t => t !== topic);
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

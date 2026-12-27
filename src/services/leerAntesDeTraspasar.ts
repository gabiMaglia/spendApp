import { isRelayConfigured } from '@/src/sync/adaptadores/supabase/relay';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { withTimeout } from '@/src/utils/withTimeout';

/** Sin respuesta del buzón se traspasa igual: nadie se queda sin traspasar. */
export const TOPE_LECTURA_PREVIA_MS = 8_000;
const PAGINAS = 20;

async function hastaElFinal(groupId: string): Promise<void> {
  for (let i = 0; i < PAGINAS; i++) {
    let falta = false;
    await drainNow(groupId, (ok, alFondo) => { falta = ok && alFondo === false; });
    if (!falta) return;
  }
}

/**
 * T-396: lo que otro cargó en el grupo (un recurrente sobre todo) tiene que
 * estar acá antes de traspasarlo. `null` si no hay buzón que leer.
 */
export function leerAntesDeTraspasar(groupId: string): Promise<void> | null {
  if (!isRelayConfigured() || !useGroupKeyStore.getState().getKey(groupId)) return null;
  return withTimeout(hastaElFinal(groupId), TOPE_LECTURA_PREVIA_MS, undefined);
}

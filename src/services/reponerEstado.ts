import { useAuthStore } from '@/src/store/authStore';
import { readJournals } from '@/src/store/deleteJournal';
import { anotarPorReponer, leerPorReponer } from '@/src/store/estadoPorReponer';
import { sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { permitirEnvio } from '@/src/sync/adaptadores/supabase/compuerta';

let enCurso: Promise<void> | null = null;

/**
 * T-395: manda lo que quedó sin reponer. Con la sesión de quien esté adentro:
 * los sobres ya están sellados y firmados, y sin ellos el grupo pierde gastos.
 */
export function reponerEstado(): Promise<void> {
  return (enCurso ??= enviarPendientes().catch(() => {}).finally(() => { enCurso = null; }));
}

async function enviarPendientes(): Promise<void> {
  for (const deuda of leerPorReponer()) {
    const u = useAuthStore.getState().currentUser;
    if (!u) return;
    // Mientras un diario tenga el topic, lo repone él (y todavía puede purgarlo).
    if (readJournals().some(j => j.pendientes.includes(deuda.topic))) continue;

    const volvio = u.id === deuda.accountId && !!deuda.siVuelve;
    let sobres = volvio ? deuda.siVuelve! : deuda.sobres;
    const anotar = () => anotarPorReponer({ ...deuda, sobres, siVuelve: undefined });
    if (volvio) anotar();
    while (sobres.length > 0) {
      const r = await permitirEnvio(() => sendEnvelope(deuda.topic, sobres[0]!, deuda.emisor, false, undefined, undefined, false));
      if (!r.ok && r.reason === 'rate_limited') return;
      if (!r.ok && r.reason !== 'too_large') break;
      sobres = sobres.slice(1);
      anotar();
    }
  }
}

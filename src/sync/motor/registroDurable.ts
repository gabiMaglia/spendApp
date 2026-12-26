import { flushScopedWrites } from '@/src/store/userScope';
import * as adaptador from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import * as appliedSlices from '@/src/sync/nucleo/appliedSlices';

/**
 * T-315 (SYN-3): los stores guardan en diferido (300 ms) y «aplicada» es
 * inmediato. Si el sistema mataba la app en el medio, la rebanada quedaba
 * dada por leída sin sus datos y nadie la volvía a pedir. Se acumulan acá y
 * `confirmar` vuelca los datos UNA vez antes de registrarlas todas.
 */
export function porRegistrar(topic: string) {
  let pendientes: { sender: string; ckey: string; entry: appliedSlices.AplicadaEntry }[] = [];
  return {
    anotar(sender: string, ckey: string, entry: appliedSlices.AplicadaEntry): void {
      pendientes.push({ sender, ckey, entry });
    },
    confirmar(): void {
      if (pendientes.length === 0) return;
      flushScopedWrites();
      for (const p of pendientes) {
        appliedSlices.registrar(adaptador.almacen, topic, p.sender, p.ckey, p.entry);
      }
      pendientes = [];
    },
  };
}

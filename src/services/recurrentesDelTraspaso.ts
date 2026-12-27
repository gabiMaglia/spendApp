import { v4 as uuidv4 } from 'uuid';

import { idHeredado, tieneHeredera } from '@/src/algorithms/cuotasHeredadas';
import { origenRecurrenteDe, type OrigenRecurrente } from '@/src/algorithms/derivedRecurring';
import { dueSlots } from '@/src/algorithms/recurrence';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { flushScopedWrites } from '@/src/store/userScope';
import { syncedNow } from '@/src/utils/syncedClock';
import type { RecurringExpense } from '@/src/types/models';

/** T-331: qué pasa con las plantillas recurrentes cuando se traspasa un grupo. */

/** Cuánto puede ir adelantado el reloj que creó una cuota para que se le crea. */
export const MARGEN_DE_CUOTA_MS = 48 * 60 * 60 * 1000;

const vivasDe = (groupId: string): RecurringExpense[] =>
  useRecurringStore.getState().recurring.filter(r => r.groupId === groupId && !r.isDeleted);

/**
 * Las cuotas del grupo viejo que ya cuentan como generadas. Sólo las que la
 * regla de su plantilla da de verdad y hasta `hasta`: el id lo escribe
 * cualquiera con la clave del grupo, y una fecha inventada correría el alta del
 * grupo nuevo (T-345).
 */
export function cuotasGeneradas(viejoId: string, hasta: number): OrigenRecurrente[] {
  const reglas = new Map(vivasDe(viejoId).map(r => [r.id, r.rule]));
  return useExpenseStore.getState().expenses.flatMap(e => {
    if (e.groupId !== viejoId || e.isDeleted) return [];
    const origen = origenRecurrenteDe(e.id);
    const regla = origen && reglas.get(origen.templateId);
    if (!origen || !regla || origen.vencimiento > hasta) return [];
    return dueSlots(regla, origen.vencimiento - 1, origen.vencimiento).length > 0 ? [origen] : [];
  });
}

/**
 * Conserva calendario, reparto, pagador, pausa y hasta dónde generó. El id es
 * nuevo: mover la plantilla no llegaba a los demás teléfonos.
 */
export function recrearRecurrentes(
  viejoId: string, nuevoId: string, createdById: string, generadas: OrigenRecurrente[]
): void {
  const { addRecurring, removeRecurring } = useRecurringStore.getState();
  const ahora = syncedNow();
  for (const vieja of vivasDe(viejoId)) {
    if (!tieneHeredera(vieja.id, nuevoId, useRecurringStore.getState().recurring)) {
      const { k: _k, s: _s, rev: _rev, ...datos } = vieja;
      // Una cuota que otro creó con el reloj adelantado ya se trasladó: no se repite.
      const yaGeneradas = generadas.filter(c => c.templateId === vieja.id).map(c => c.vencimiento);
      const lastMaterializedAt = yaGeneradas.length > 0
        ? Math.max(vieja.lastMaterializedAt ?? 0, ...yaGeneradas)
        : vieja.lastMaterializedAt;
      addRecurring({
        ...datos, id: idHeredado(vieja.id, uuidv4()), groupId: nuevoId, lastMaterializedAt,
        createdById, createdAt: ahora, updatedAt: ahora,
      });
    }
    removeRecurring(vieja.id);
  }
  // El alta y la baja van al disco ya, junto con el resto del traspaso.
  flushScopedWrites();
  schedulePublish(nuevoId, undefined, { silenciosa: true });
}

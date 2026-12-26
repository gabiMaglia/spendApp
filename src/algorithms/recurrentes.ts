import { occurrenceAt, occurrenceAtUtc } from './recurrence';
import { TOLERANCIA_RELOJ_MS } from '@/src/store/relojDelMerge';
import type { RecurringExpense } from '@/src/types/models';

/** Lo puro de pausar, cancelar y mostrar recurrentes (T-312). Ver ALGORITHMS §9. */

/** Fecha visible de la próxima cuota, o `null` si la regla ya terminó. */
export function proximaCuota(t: RecurringExpense, now: number): number | null {
  const desde = Math.max(now, t.lastMaterializedAt ?? 0);
  for (let n = 0; n < 10_000; n++) {
    const legacy = occurrenceAtUtc(t.rule, n);
    if (t.rule.endDate !== undefined && legacy > t.rule.endDate) return null;
    if (legacy > desde) return occurrenceAt(t.rule, n);
  }
  return null;
}

const plausible = (v: unknown, now: number): v is number =>
  typeof v === 'number' && v <= now + TOLERANCIA_RELOJ_MS;

/**
 * Corrige el merge por niveles en lo que el LWW del «resto» no sostiene:
 *
 * - **Cancelar no tiene vuelta.** Un aparato que todavía no se enteró avanza
 *   `lastMaterializedAt` con un `updatedAt` más nuevo que la baja y la
 *   resucitaría. La baja gana siempre.
 * - `lastMaterializedAt` no retrocede.
 *
 * En los dos casos, si la copia que hay que corregir es la más nueva, se sube
 * `updatedAt` para que también un teléfono viejo la acepte (`republicar`).
 */
export function conciliarPlantillas(
  current: readonly RecurringExpense[],
  incoming: readonly RecurringExpense[],
  merged: readonly RecurringExpense[],
  now: number,
): { recurring: RecurringExpense[]; republicar: string[] } {
  const antes = new Map(current.map(r => [r.id, r]));
  const despues = new Map(merged.map(r => [r.id, r]));
  const republicar = new Set<string>();

  for (const inc of incoming) {
    const cur = antes.get(inc.id);
    const res = despues.get(inc.id);
    if (!cur || !res) continue;

    const cambios: Partial<RecurringExpense> = {};
    const marcas = [cur, inc, res].map(r => r.lastMaterializedAt).filter(v => plausible(v, now)) as number[];
    const marca = marcas.length > 0 ? Math.max(...marcas) : null;
    if (marca !== null && marca > (res.lastMaterializedAt ?? -Infinity)) cambios.lastMaterializedAt = marca;

    /** La copia que hay que corregir en los demás, si quedó como la más nueva. */
    let atrasada: RecurringExpense | undefined;
    if (cur.isDeleted === true || (inc.isDeleted === true && plausible(inc.updatedAt, now))) {
      if (res.isDeleted !== true) cambios.isDeleted = true;
      const viva = cur.isDeleted !== true ? cur : inc.isDeleted !== true ? inc : undefined;
      if (viva && viva.updatedAt >= (viva === cur ? inc : cur).updatedAt) atrasada = viva;
    } else if (marca !== null && inc.updatedAt >= cur.updatedAt && !(inc.lastMaterializedAt! >= marca)) {
      atrasada = inc;
    }

    if (atrasada && plausible(atrasada.updatedAt, now)) {
      cambios.updatedAt = atrasada.updatedAt + 1;
      if (res.groupId !== '') republicar.add(res.groupId);
    }
    if (Object.keys(cambios).length > 0) despues.set(inc.id, { ...res, ...cambios });
  }

  return { recurring: merged.map(r => despues.get(r.id)!), republicar: [...republicar] };
}

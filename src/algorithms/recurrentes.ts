import { dueSlots, occurrenceAt, occurrenceAtUtc } from './recurrence';
import { origenRecurrenteDe } from './derivedRecurring';
import { TOLERANCIA_RELOJ_MS } from '@/src/store/relojDelMerge';
import type { Expense, RecurringExpense } from '@/src/types/models';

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

/** `lastMaterializedAt` al reanudar: da por salteado todo lo vencido en la pausa. */
export function marcaAlReanudar(t: RecurringExpense, now: number): number | null {
  return dueSlots(t.rule, t.lastMaterializedAt, now).at(-1)?.legacy ?? t.lastMaterializedAt;
}

const plausible = (v: number | null | undefined, now: number): v is number =>
  typeof v === 'number' && v <= now + TOLERANCIA_RELOJ_MS;

const menor = (...vs: (number | undefined)[]): number | undefined => {
  const ok = vs.filter((v): v is number => typeof v === 'number');
  return ok.length > 0 ? Math.min(...ok) : undefined;
};

function unirPausas(a: RecurringExpense['pausas'], b: RecurringExpense['pausas']) {
  if (!a && !b) return undefined;
  const porClave = new Map([...(a ?? []), ...(b ?? [])].map(p => [`${p.desde}-${p.hasta}`, p]));
  return [...porClave.values()].sort((x, y) => x.desde - y.desde);
}

/**
 * Corrige el merge por niveles en lo que el LWW del «resto» no sostiene:
 *
 * - **Cancelar no tiene vuelta.** Un aparato que todavía no se enteró avanza
 *   `lastMaterializedAt` con un `updatedAt` más nuevo que la baja y la
 *   resucitaría. La baja gana siempre y, si la copia viva es más nueva, sube su
 *   `updatedAt` para que también un teléfono viejo la acepte (`republicar`).
 * - `lastMaterializedAt` no retrocede y los tramos pausados se unen.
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
    if (marcas.length > 0 && Math.max(...marcas) > (res.lastMaterializedAt ?? -Infinity)) {
      cambios.lastMaterializedAt = Math.max(...marcas);
    }
    const pausas = unirPausas(cur.pausas, inc.pausas);
    if (pausas && pausas.length !== (res.pausas?.length ?? 0)) cambios.pausas = pausas;

    const bajaAjena = inc.isDeleted && plausible(inc.updatedAt, now);
    if (cur.isDeleted || bajaAjena) {
      if (!res.isDeleted) cambios.isDeleted = true;
      const cancelledAt = menor(cur.cancelledAt, inc.cancelledAt);
      if (cancelledAt !== res.cancelledAt) cambios.cancelledAt = cancelledAt;

      const viva = !cur.isDeleted ? cur : !inc.isDeleted ? inc : null;
      const baja = cur.isDeleted ? cur : inc;
      if (viva && plausible(viva.updatedAt, now) && viva.updatedAt >= baja.updatedAt) {
        cambios.updatedAt = viva.updatedAt + 1;
        if (res.groupId !== '') republicar.add(res.groupId);
      }
    }

    if (Object.keys(cambios).length > 0) despues.set(inc.id, { ...res, ...cambios });
  }

  return { recurring: merged.map(r => despues.get(r.id)!), republicar: [...republicar] };
}

/** ¿Esta cuota vence cuando la plantilla ya estaba cancelada o pausada? */
function sobra(t: RecurringExpense, vencimiento: number): boolean {
  if (t.isDeleted) return t.cancelledAt !== undefined && vencimiento > t.cancelledAt;
  // Pausada: `rev` es el momento de la pausa (va en el núcleo firmado).
  if (!t.isActive && t.rev !== undefined && vencimiento > t.rev) return true;
  return (t.pausas ?? []).some(p => vencimiento > p.desde && vencimiento <= p.hasta);
}

/**
 * Lápidas para las cuotas que no debieron crearse. `updatedAt` es determinista
 * (todos los aparatos calculan la misma) y una restaurada a mano se respeta.
 */
export function cuotasSobrantes(
  expenses: readonly Expense[], templates: readonly RecurringExpense[],
): Expense[] {
  const frenadas = new Map(templates
    .filter(t => t.isDeleted || !t.isActive || t.pausas?.length)
    .map(t => [t.id, t]));
  if (frenadas.size === 0) return [];

  return expenses.flatMap(e => {
    if (e.isDeleted || e.restoredById) return [];
    const origen = origenRecurrenteDe(e.id);
    const t = origen && frenadas.get(origen.templateId);
    if (!origen || !t || t.groupId !== e.groupId || !sobra(t, origen.vencimiento)) return [];
    return [{ ...e, isDeleted: true, updatedAt: e.updatedAt + 1 }];
  });
}

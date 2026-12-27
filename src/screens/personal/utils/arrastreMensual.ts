import type { CurrencyCode } from '@/src/constants/currencies';
import { convertMinor, type FxCache } from '@/src/services/fx';
import { toMonthKey } from '@/src/store/personalStore';
import { nextMonth } from '@/src/utils/monthLabel';
import { mesDeArrastre } from '@/src/utils/toMonthKey';
import type { PersonalBudget, PersonalEntry } from '@/src/types/models';

export type ResultadoArrastre =
  | { status: 'ok'; remaining: number }
  | { status: 'pendiente' };

/** Monedas con movimientos vivos en el mes (para saber qué cotizaciones hacen falta). */
export function monedasDelMes(entries: readonly PersonalEntry[], month: string): CurrencyCode[] {
  const set = new Set<CurrencyCode>();
  for (const e of entries) if (!e.isDeleted && toMonthKey(e.date) === month) set.add(e.currency);
  return Array.from(set);
}

function signo(e: PersonalEntry): number {
  switch (e.kind) {
    case 'income':
    case 'payment_in':   return 1;
    case 'carryover':    return e.isPositiveCarryover ? 1 : -1;
    default:             return -1; // expense, payment_out, group_replicated
  }
}

/**
 * Sobrante (o excedido) del mes que se cierra, en unidades menores de la
 * moneda del presupuesto.
 *
 * EXCEPCIÓN del PO (2026-11-04) a la regla 7 de CLAUDE.md: acá la conversión SÍ
 * entra a un registro (el carryover), con la cotización vigente al cierre.
 * Se netea por moneda en enteros exactos y se convierte cada neto una sola vez
 * (mismo `convertMinor` que `sumConverted`), nunca por entrada.
 *
 * Lo que me deben NO entra (T-313): es un valor vivo que sólo suma en el mes
 * actual; arrastrarlo lo contaba de nuevo cada mes.
 *
 * Si falta la cotización de alguna moneda presente devuelve `pendiente`: un
 * cierre con un número incompleto sería peor que cerrar más tarde.
 */
export function calcularArrastre(p: {
  entries: readonly PersonalEntry[];
  month: string;
  budget: PersonalBudget;
  fx: FxCache | null;
}): ResultadoArrastre {
  const cy = p.budget.currency;
  const netos = new Map<CurrencyCode, number>();
  for (const e of p.entries) {
    if (e.isDeleted || toMonthKey(e.date) !== p.month) continue;
    netos.set(e.currency, (netos.get(e.currency) ?? 0) + signo(e) * e.amount);
  }

  let remaining = p.budget.monthlyAmount;
  for (const [currency, neto] of netos) {
    if (neto === 0) continue; // nada que convertir, no hace falta cotización
    const convertido = convertMinor(neto, currency, cy, p.fx);
    if (convertido === null) return { status: 'pendiente' };
    remaining += convertido;
  }
  return { status: 'ok', remaining };
}

export type Arrastre = { cerrado: string; mes: string; remaining: number };
export type Cierre = {
  arrastres: Arrastre[];
  /** Hasta dónde quedó cerrado: es el nuevo «último mes visto». */
  visto: string;
  /** Monedas a cotizar si se frenó antes del mes actual. */
  faltan: CurrencyCode[];
};

// Uno borrado cuenta: volver a cerrarlo lo resucitaría (T-326).
const yaArrastrado = (entries: readonly PersonalEntry[], month: string) =>
  entries.some(e => e.kind === 'carryover' && mesDeArrastre(e) === month);

/**
 * Cierra mes por mes desde `desde` hasta el anterior a `hasta`, acumulando: el
 * sobrante de cada uno entra como movimiento del siguiente (T-313).
 *
 * Un mes que ya tiene su arrastre no se vuelve a cerrar. Si falta una
 * cotización se frena ahí: lo anterior queda cerrado y se retoma desde ese mes.
 * Sin presupuesto configurado no hay sobrante que llevar.
 */
export function cerrarMeses(p: {
  entries: readonly PersonalEntry[];
  desde: string;
  hasta: string;
  budget: PersonalBudget;
  fx: FxCache | null;
}): Cierre {
  const arrastres: Arrastre[] = [];
  if (yaArrastrado(p.entries, p.hasta) || p.budget.monthlyAmount <= 0) {
    return { arrastres, visto: p.hasta, faltan: [] };
  }
  const todos = [...p.entries];
  let month = p.desde;
  while (month < p.hasta) {
    const mes = nextMonth(month);
    if (!yaArrastrado(todos, mes)) {
      const r = calcularArrastre({ entries: todos, month, budget: p.budget, fx: p.fx });
      if (r.status === 'pendiente') {
        const faltan = new Set<CurrencyCode>();
        for (let m = month; m < p.hasta; m = nextMonth(m)) monedasDelMes(p.entries, m).forEach(c => faltan.add(c));
        return { arrastres, visto: month, faltan: Array.from(faltan) };
      }
      if (r.remaining !== 0) {
        arrastres.push({ cerrado: month, mes, remaining: r.remaining });
        todos.push({
          kind: 'carryover', isDeleted: false, currency: p.budget.currency,
          amount: Math.abs(r.remaining), isPositiveCarryover: r.remaining > 0,
          date: new Date(`${mes}-01T12:00:00`).getTime(),
        } as PersonalEntry);
      }
    }
    month = mes;
  }
  return { arrastres, visto: month, faltan: [] };
}

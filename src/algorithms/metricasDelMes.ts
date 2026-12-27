import { cuotaHeredada } from '@/src/algorithms/cuotasHeredadas';
import { gruposDeConsumo } from '@/src/algorithms/gruposQueCuentan';
import { esGastoDeTraspaso } from '@/src/algorithms/traspaso';
import { mismaPersona } from '@/src/store/identityAlias';
import { toMonthKey } from '@/src/store/personalStore';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group, PersonalCategory, PersonalEntry } from '@/src/types/models';

/**
 * Métricas de Actividad (T-308, spec 2026-12-03). «Lo que te tocó» es MI PARTE
 * de los gastos de grupo más mis gastos personales: a propósito NO es el
 * «Gastado» de Personal (lo que salió de mi bolsillo, ADR-006 d3). Una moneda
 * por vez, nunca convertida (regla 7).
 */
export type CategoriaMetrica = PersonalCategory | 'otras';

export type FuentesMetricas = {
  expenses: Expense[]; personalEntries: PersonalEntry[]; groups: Group[];
  archivedIds: string[]; me: string;
};

export type MetricasDelMes = {
  loQueTeToco: number;
  mesAnterior: number;
  categorias: { categoria: CategoriaMetrica; monto: number }[];
  semanas: [number, number, number, number];
};

const MAX_CATEGORIAS = 5;

export function mesAnteriorDe(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
}

type Aporte = { monto: number; categoria: PersonalCategory; date: number; currency: CurrencyCode };

/** Cada cosa que «me tocó», sin filtrar por mes ni moneda. */
function aportes(f: FuentesMetricas): Aporte[] {
  const grupos = new Set(gruposDeConsumo(f.groups, f.archivedIds, f.me).map(g => g.id));
  const deGrupo = f.expenses
    .filter(e => !e.isDeleted && grupos.has(e.groupId) && !esGastoDeTraspaso(e, f.groups) && !cuotaHeredada(e, f.groups))
    .map(e => ({
      monto: e.splits.filter(s => mismaPersona(s.userId, f.me)).reduce((t, s) => t + s.amount, 0),
      categoria: e.category, date: e.date, currency: e.currency,
    }));
  // Sólo `expense`: ingresos, saldados, arrastres y réplicas viejas
  // (`group_replicated`, ya contadas por el gasto de origen) quedan afuera.
  const personales = f.personalEntries
    .filter(p => !p.isDeleted && p.kind === 'expense')
    .map(p => ({ monto: p.amount, categoria: p.category, date: p.date, currency: p.currency }));
  return [...deGrupo, ...personales].filter(a => a.monto > 0);
}

export function semanaDe(ts: number): 0 | 1 | 2 | 3 {
  const dia = new Date(ts).getDate();
  return dia <= 7 ? 0 : dia <= 14 ? 1 : dia <= 21 ? 2 : 3;
}

export function metricasDelMes(f: FuentesMetricas, mes: string, moneda: CurrencyCode): MetricasDelMes {
  const todos = aportes(f).filter(a => a.currency === moneda);
  const delMes = todos.filter(a => toMonthKey(a.date) === mes);
  const anterior = mesAnteriorDe(mes);

  const porCategoria = new Map<PersonalCategory, number>();
  const semanas: [number, number, number, number] = [0, 0, 0, 0];
  for (const a of delMes) {
    porCategoria.set(a.categoria, (porCategoria.get(a.categoria) ?? 0) + a.monto);
    semanas[semanaDe(a.date)] += a.monto;
  }
  const ordenadas = [...porCategoria]
    .map(([categoria, monto]) => ({ categoria: categoria as CategoriaMetrica, monto }))
    .sort((x, y) => y.monto - x.monto);
  const categorias = ordenadas.length > MAX_CATEGORIAS + 1
    ? [...ordenadas.slice(0, MAX_CATEGORIAS),
       { categoria: 'otras' as const, monto: ordenadas.slice(MAX_CATEGORIAS).reduce((t, c) => t + c.monto, 0) }]
    : ordenadas;

  return {
    loQueTeToco: delMes.reduce((t, a) => t + a.monto, 0),
    mesAnterior: todos.filter(a => toMonthKey(a.date) === anterior).reduce((t, a) => t + a.monto, 0),
    categorias,
    semanas,
  };
}

export function monedasConDatos(f: FuentesMetricas, mes: string): CurrencyCode[] {
  const total = new Map<CurrencyCode, number>();
  for (const a of aportes(f)) {
    if (toMonthKey(a.date) === mes) total.set(a.currency, (total.get(a.currency) ?? 0) + a.monto);
  }
  return [...total].sort((x, y) => y[1] - x[1]).map(([c]) => c);
}

export function monedaInicial(monedas: CurrencyCode[], monedaPresupuesto: CurrencyCode | null): CurrencyCode | null {
  if (monedaPresupuesto && monedas.includes(monedaPresupuesto)) return monedaPresupuesto;
  return monedas[0] ?? null;
}

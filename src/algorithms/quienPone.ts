import { expensePayers } from '@/src/algorithms/payers';
import { cuotaHeredada } from '@/src/algorithms/cuotasHeredadas';
import { gruposDeConsumo } from '@/src/algorithms/gruposQueCuentan';
import { esGastoDeTraspaso } from '@/src/algorithms/traspaso';
import { mismaPersona } from '@/src/store/identityAlias';
import { toMonthKey } from '@/src/store/personalStore';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group } from '@/src/types/models';

/** «Quién pone más» de Métricas (T-308): siempre dentro de UN grupo. */
export type FilaQuienPone = { userId: string; pago: number; leToca: number };

const delMes = (e: Expense, mes: string, moneda: CurrencyCode) =>
  !e.isDeleted && e.currency === moneda && toMonthKey(e.date) === mes;

export function quienPone(
  expenses: Expense[], groupId: string, mes: string, moneda: CurrencyCode, me: string, groups: Group[] = [],
): FilaQuienPone[] {
  const filas = new Map<string, FilaQuienPone>();
  // Mis identidades viejas y la activa son una sola persona: una sola fila.
  const fila = (id: string) => {
    const userId = mismaPersona(id, me) ? me : id;
    let f = filas.get(userId);
    if (!f) { f = { userId, pago: 0, leToca: 0 }; filas.set(userId, f); }
    return f;
  };
  for (const e of expenses) {
    if (e.groupId !== groupId || !delMes(e, mes, moneda) || esGastoDeTraspaso(e, groups) || cuotaHeredada(e, groups)) continue;
    for (const p of expensePayers(e)) fila(p.userId).pago += p.amount;
    for (const s of e.splits) fila(s.userId).leToca += s.amount;
  }
  return [...filas.values()].sort((a, b) => b.pago - a.pago);
}

export function gruposConGasto(
  f: { expenses: Expense[]; groups: Group[]; archivedIds: string[]; me: string },
  mes: string, moneda: CurrencyCode,
): { id: string; name: string; total: number }[] {
  return gruposDeConsumo(f.groups, f.archivedIds, f.me)
    .filter(g => g.currency === moneda)
    .map(g => ({
      id: g.id, name: g.name,
      total: f.expenses
        .filter(e => e.groupId === g.id && delMes(e, mes, moneda) && !esGastoDeTraspaso(e, f.groups) && !cuotaHeredada(e, f.groups))
        .reduce((t, e) => t + e.amount, 0),
    }))
    .filter(g => g.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

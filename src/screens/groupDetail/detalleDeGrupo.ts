import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo, type DeudaPar } from '@/src/algorithms/deudasDelGrupo';
import { idCanonico } from '@/src/store/identityAlias';
import { formatMoney, type CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group, Payment } from '@/src/types/models';

/** Lógica pura del detalle de grupo. T-223: salió de `app/groups/[id].tsx`. */

export type TimelineItem =
  | { type: 'expense'; data: Expense; ts: number }
  | { type: 'payment'; data: Payment; ts: number };

/** Gastos y pagos vivos del grupo, mezclados y con lo más nuevo arriba. */
export function armarTimeline(
  expenses: readonly Expense[], payments: readonly Payment[], groupId: string | undefined,
): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const e of expenses) {
    if (e.groupId === groupId && !e.isDeleted) items.push({ type: 'expense', data: e, ts: e.date });
  }
  for (const p of payments) {
    if (p.groupId === groupId && !p.isDeleted) items.push({ type: 'payment', data: p, ts: p.date });
  }
  return items.sort((a, b) => b.ts - a.ts);
}

/** Deuda por par del grupo (T-225), con los mismos pagos que cuentan que el resto del detalle. */
export function deudasDeGrupo(
  expenses: readonly Expense[], payments: readonly Payment[], group: Group, groups: readonly Group[],
): DeudaPar[] {
  const libro = libroDeDeudas(group, { groups, expenses, payments });
  return deudasDelGrupo(libro.expenses, libro.payments, group.memberIds);
}

type Monto = { currency: CurrencyCode; amount: number };
export type CuentasConPersona = { userId: string; meDebe: Monto[]; leDebo: Monto[] };

/**
 * Con cada persona que tiene algo pendiente conmigo: lo que me debe y lo que le
 * debo, por moneda y sin compensar (T-225). Es lo que dicen los avisos de
 * expulsar y de salir: el PO quiere saber a quién le debe y quién le debe.
 */
export function cuentasPorPersona(deudas: readonly DeudaPar[], yo: string): CuentasConPersona[] {
  const mio = idCanonico(yo);
  const porPersona = new Map<string, CuentasConPersona>();
  const de = (uid: string) => {
    let c = porPersona.get(uid);
    if (!c) { c = { userId: uid, meDebe: [], leDebo: [] }; porPersona.set(uid, c); }
    return c;
  };
  for (const d of deudas) {
    if (d.acreedor === mio) de(d.deudor).meDebe.push({ currency: d.currency, amount: d.monto });
    else if (d.deudor === mio) de(d.acreedor).leDebo.push({ currency: d.currency, amount: d.monto });
  }
  return [...porPersona.values()];
}

/**
 * Las deudas vivas del grupo como texto de aviso, una línea por par (T-228):
 * lo que se deja de ver si el creador borra el grupo.
 */
export function lineasDeDeudas(
  deudas: readonly DeudaPar[],
  nombre: (id: string) => string,
  t: (k: string, o: Record<string, string>) => string,
): string {
  const porPar = new Map<string, DeudaPar[]>();
  for (const d of deudas) {
    const k = `${d.deudor}|${d.acreedor}`;
    porPar.set(k, [...(porPar.get(k) ?? []), d]);
  }
  return [...porPar.values()].map(ds => t('group_detail.debt_between', {
    from: nombre(ds[0]!.deudor),
    to: nombre(ds[0]!.acreedor),
    amounts: ds.map(d => formatMoney(d.monto, d.currency)).join(', '),
  })).join('\n');
}

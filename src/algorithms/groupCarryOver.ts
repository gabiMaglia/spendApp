import type { BalanceByCurrency, Expense, Payer, Split } from '@/src/types/models';
import type { CurrencyCode } from '@/src/constants/currencies';
import { syncedNow } from '@/src/utils/syncedClock';
import { idDeTraspaso } from './traspaso';

/**
 * El traspaso de un grupo (T-058, PO 2026-09-20) no copia sus gastos — arma
 * UN `Expense` por moneda presente en el balance final del grupo viejo,
 * usando el mecanismo de pagadores múltiples que ya existe (T-025): quien
 * tenía saldo a favor queda como pagador de su crédito, quien debía queda en
 * `splits` por su deuda. Es la salida de `calculateBalancesByCurrency`
 * convertida en un registro, no un cálculo nuevo.
 *
 * Nunca mezcla monedas en un mismo `Expense` (regla de negocio #7): si el
 * grupo tenía saldos abiertos en ARS y USD, salen dos `Expense` distintos.
 * Una moneda ya saldada en 0 no genera ningún registro — no hay nada que
 * trasladar.
 */
export function buildCarryOverExpenses(
  balancesByCurrency: BalanceByCurrency[],
  groupId: string,
  description: string,
  createdById: string,
): Expense[] {
  const porMoneda = new Map<CurrencyCode, { userId: string; amount: number }[]>();

  for (const b of balancesByCurrency) {
    for (const { currency, amount } of b.balances) {
      if (amount === 0) continue;
      const lista = porMoneda.get(currency) ?? [];
      lista.push({ userId: b.userId, amount });
      porMoneda.set(currency, lista);
    }
  }

  const ahora = syncedNow();
  const expenses: Expense[] = [];

  for (const [currency, entradas] of porMoneda) {
    const gasto = gastoDeSaldos(entradas, {
      id: idDeTraspaso(groupId, currency), groupId, currency, description, at: ahora, createdById,
    });
    if (gasto) expenses.push(gasto);
  }

  return expenses;
}

/**
 * Un juego de saldos de una moneda convertido en gasto: quien tiene a favor es
 * pagador de su crédito y quien debe va en `splits`. `null` si no hay nada que
 * trasladar, o si no cierra: un gasto así cambiaría la deuda.
 */
export function gastoDeSaldos(
  entradas: { userId: string; amount: number }[],
  datos: { id: string; groupId: string; currency: CurrencyCode; description: string; at: number; createdById: string },
): Expense | null {
  const payers: Payer[] = entradas.filter(e => e.amount > 0).map(a => ({ userId: a.userId, amount: a.amount }));
  const splits: Split[] = entradas.filter(e => e.amount < 0)
    .map(d => ({ userId: d.userId, amount: -d.amount, isPaid: false }));
  if (payers.length === 0 || splits.length === 0 || !cierra(entradas)) return null;

  return {
    id: datos.id,
    groupId: datos.groupId,
    description: datos.description,
    amount: payers.reduce((s, p) => s + p.amount, 0),
    currency: datos.currency,
    paidById: payers[0]!.userId,
    payers,
    splits,
    splitMode: 'custom',
    category: 'other',
    date: datos.at,
    createdAt: datos.at,
    createdById: datos.createdById,
    updatedAt: datos.at,
    isDeleted: false,
  };
}

const cierra = (entradas: { amount: number }[]) => entradas.reduce((s, e) => s + e.amount, 0) === 0;

/** Si alguna moneda no suma 0, trasladarla cambiaría la deuda. */
export function saldosCierran(saldos: BalanceByCurrency[]): boolean {
  const porMoneda = new Map<CurrencyCode, { amount: number }[]>();
  for (const { balances } of saldos) {
    for (const b of balances) porMoneda.set(b.currency, [...(porMoneda.get(b.currency) ?? []), b]);
  }
  return [...porMoneda.values()].every(cierra);
}

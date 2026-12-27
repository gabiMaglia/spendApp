import { formatMoney } from '@/src/constants/currencies';
import type { CurrencyCode } from '@/src/constants/currencies';
import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { repartoParejo, type Acreedor } from '@/src/algorithms/repartoSaldo';
import { idCanonico } from '@/src/store/identityAlias';
import type { Balance, Expense, Group, Payment } from '@/src/types/models';

/**
 * Lógica pura de «Saldar deuda». T-223: salió de `app/settle/new.tsx` tal
 * cual; los montos son enteros en menor unidad (ADR-002).
 */

/**
 * A quién se le paga lo que hay en pantalla. En modo «todo» sale del mismo
 * reparto que escribe el guardado (T-358); sin monto todavía, son todos.
 */
export function destinatariosDelSaldo(
  modoTodo: boolean, acreedores: Acreedor[], amount: number, toId: string,
): string[] {
  if (!modoTodo) return [toId];
  const reparto = repartoParejo(acreedores, amount);
  return (reparto.length > 0 ? reparto : acreedores).map(r => r.userId);
}

/** Balances reales del grupo en esta moneda: gastos MENOS lo ya pagado. */
export function balancesEnMoneda(
  group: Group | undefined,
  allExpenses: Expense[],
  allPayments: Payment[],
  currency: CurrencyCode,
  groups: readonly Group[],
): Balance[] {
  if (!group) return [];

  const libro = libroDeDeudas(group, { groups, expenses: allExpenses, payments: allPayments });
  const porMoneda = calculateBalancesByCurrency(libro.expenses, libro.payments, group.memberIds);
  return porMoneda.map(u => ({
    userId: u.userId,
    amount: u.balances.find(b => b.currency === currency)?.amount ?? 0,
  }));
}

type Traductor = (key: string, opts: { amount: string }) => string;

/** Lo que hay que mostrarle al lado del nombre al elegir a alguien. */
export function hintDe(
  balances: Balance[], uid: string, currency: CurrencyCode, t: Traductor,
): string | undefined {
  const saldo = balances.find(b => b.userId === idCanonico(uid))?.amount ?? 0;
  if (saldo === 0) return undefined;
  return saldo > 0
    ? t('settle.hint_owed', { amount: formatMoney(saldo, currency) })
    : t('settle.hint_owes', { amount: formatMoney(Math.abs(saldo), currency) });
}

export function puedeGuardarSaldo({
  amount, exceedsMax, fromId, toId, groupId, grupoArchivado,
}: {
  amount: number;
  exceedsMax: boolean;
  fromId: string;
  toId: string;
  groupId: string;
  grupoArchivado: boolean;
}): boolean {
  return amount > 0 && !exceedsMax && fromId.length > 0 && toId.length > 0 && fromId !== toId && groupId.length > 0 && !grupoArchivado;
}

import { calculateBalancesByCurrency } from '../calculateBalances';
import type { Expense, Payment } from '@/src/types/models';

/** ARQ-4 (T-325): lo borrado (tombstone) no suma en los saldos por moneda. */

const gasto = (id: string, over: Partial<Expense> = {}): Expense => ({
  id, updatedAt: 1, isDeleted: false, groupId: 'g1', description: 'x', amount: 10_000,
  currency: 'ARS', paidById: 'u1', splitMode: 'custom', category: 'other',
  date: 1, createdAt: 1, createdById: 'u1',
  splits: [{ userId: 'u2', amount: 10_000, isPaid: false }],
  ...over,
});

const pago = (id: string, over: Partial<Payment> = {}): Payment => ({
  id, updatedAt: 1, isDeleted: false, groupId: 'g1', fromUserId: 'u2', toUserId: 'u1',
  amount: 4_000, currency: 'ARS', date: 1, createdAt: 1, createdById: 'u2',
  ...over,
});

const deU2 = (expenses: Expense[], payments: Payment[]) =>
  calculateBalancesByCurrency(expenses, payments, ['u1', 'u2'])
    .find(b => b.userId === 'u2')!.balances;

describe('calculateBalancesByCurrency · tombstones', () => {
  it('un gasto borrado no suma, ni siquiera en otra moneda', () => {
    const borrados = [
      gasto('e2', { isDeleted: true }),
      gasto('e3', { isDeleted: true, currency: 'USD' }),
    ];
    expect(deU2([gasto('e1'), ...borrados], [])).toEqual([{ currency: 'ARS', amount: -10_000 }]);
  });

  it('un pago borrado no descuenta deuda', () => {
    expect(deU2([gasto('e1')], [pago('p1'), pago('p2', { isDeleted: true })]))
      .toEqual([{ currency: 'ARS', amount: -6_000 }]);
  });
});

import { miParteDelGasto } from '../activityFormat';
import type { Expense } from '@/src/types/models';

/** T-322: con varios pagadores, mi parte es lo que puse menos lo que me toca. */
const gasto = (pagado: Record<string, number>): Expense => ({
  id: 'e', amount: 100, paidById: Object.keys(pagado)[0],
  payers: Object.entries(pagado).map(([userId, amount]) => ({ userId, amount })),
  splits: [{ userId: 'yo', amount: 50 }, { userId: 'ana', amount: 50 }],
} as Expense);

describe('miParteDelGasto con varios pagadores', () => {
  it.each([
    [{ ana: 50, yo: 50 }, null],
    [{ yo: 50, ana: 50 }, null],
    [{ ana: 70, yo: 30 }, -20],
    [{ ana: 30, yo: 70 }, 20],
  ])('pagado %j', (pagado, esperado) => {
    expect(miParteDelGasto(gasto(pagado), 'yo')).toBe(esperado);
  });
});

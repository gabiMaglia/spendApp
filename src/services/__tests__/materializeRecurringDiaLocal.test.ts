import { materializeRecurring } from '../materializeRecurring';
import type { RecurringExpense } from '@/src/types/models';

/**
 * ARQ-4 (T-325): la fecha que se guarda es el día LOCAL, no el de UTC (T-263).
 * Una carga cerca de medianoche distingue los dos calendarios: la de las 22:00
 * al oeste de Greenwich, la de las 00:30 al este. En UTC son el mismo y no hay
 * nada que distinguir.
 */

const local = (y: number, m: number, day: number, h: number, mi: number) =>
  new Date(y, m - 1, day, h, mi).getTime();
const ymdhm = (ts: number) => {
  const x = new Date(ts);
  return [x.getFullYear(), x.getMonth() + 1, x.getDate(), x.getHours(), x.getMinutes()];
};

function template(groupId: string, startDate: number): RecurringExpense {
  return {
    id: 't1', groupId, description: 'Alquiler', amount: 50000, currency: 'ARS',
    paidById: 'ua', splitMode: 'equal', memberIds: ['ua', 'ub'], category: 'other',
    rule: { frequency: 'monthly', startDate },
    lastMaterializedAt: null, isActive: true,
    createdAt: startDate, createdById: 'ua', updatedAt: 0, isDeleted: false,
  } as RecurringExpense;
}

describe.each([
  ['22:00 del 30', 30, 22, 0],
  ['00:30 del 31', 31, 0, 30],
])('materializeRecurring · fecha local de una carga a las %s', (_caso, dia, h, mi) => {
  const plantilla = (groupId: string) => template(groupId, local(2026, 1, dia, h, mi));
  const ahora = local(2026, 3, 1, 12, 0);

  it('el movimiento personal de febrero cae el 28 a la misma hora', () => {
    const r = materializeRecurring([plantilla('')], ahora);
    expect(r.personalEntries.map(e => ymdhm(e.date))).toEqual([
      [2026, 1, dia, h, mi], [2026, 2, 28, h, mi],
    ]);
  });

  it('el gasto de grupo de febrero cae el 28 a la misma hora', () => {
    const r = materializeRecurring([plantilla('g1')], ahora);
    expect(r.expenses.map(e => ymdhm(e.date))).toEqual([
      [2026, 1, dia, h, mi], [2026, 2, 28, h, mi],
    ]);
  });
});

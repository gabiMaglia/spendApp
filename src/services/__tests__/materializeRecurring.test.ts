import { materializeRecurring } from '../materializeRecurring';
import { occurrenceAtUtc } from '@/src/algorithms/recurrence';
import type { RecurringExpense } from '@/src/types/models';
import { useExpenseStore } from '@/src/store/expenseStore';

// Mediodía LOCAL: la fecha del gasto es la del calendario del aparato (T-263).
const d = (y: number, m: number, day: number) => new Date(y, m - 1, day, 12).getTime();
const diaLocal = (ts: number) => {
  const x = new Date(ts);
  return [x.getFullYear(), x.getMonth() + 1, x.getDate()];
};
// La identidad de la cuota (`updatedAt`, `lastMaterializedAt`) es el instante UTC
// original, que con horario de verano difiere en una hora de la fecha local.
const cuota = (n: number) => occurrenceAtUtc(template().rule, n);

function template(over: Partial<RecurringExpense> = {}): RecurringExpense {
  return {
    id: 't1', groupId: 'g1', description: 'Alquiler', amount: 50000, currency: 'ARS',
    paidById: 'ua', splitMode: 'equal', memberIds: ['ua', 'ub'], category: 'home',
    rule: { frequency: 'monthly', startDate: d(2026, 1, 10) },
    lastMaterializedAt: null, isActive: true,
    createdAt: d(2026, 1, 1), createdById: 'ua', updatedAt: 0, isDeleted: false,
    ...over,
  } as RecurringExpense;
}

describe('materializeRecurring', () => {
  it('crea un gasto por vencimiento vencido', () => {
    const r = materializeRecurring([template()], d(2026, 3, 15));
    expect(r.expenses).toHaveLength(3);
    expect(r.expenses[0]!.description).toBe('Alquiler');
  });

  it('cada gasto lleva la fecha de SU vencimiento, no la de hoy', () => {
    const r = materializeRecurring([template()], d(2026, 3, 15));
    expect(r.expenses.map(e => diaLocal(e.date)))
      .toEqual([[2026, 1, 10], [2026, 2, 10], [2026, 3, 10]]);
  });

  it('reparte con el modo de la plantilla y la suma cierra', () => {
    const r = materializeRecurring([template({ amount: 50001 })], d(2026, 1, 15));
    const e = r.expenses[0]!;
    expect(e.splits).toHaveLength(2);
    expect(e.splits.reduce((t, s) => t + s.amount, 0)).toBe(50001);
  });

  it('avanza lastMaterializedAt al último vencimiento', () => {
    const r = materializeRecurring([template()], d(2026, 3, 15));
    expect(r.updatedTemplates).toEqual([{ id: 't1', lastMaterializedAt: cuota(2) }]);
  });

  // IDEMPOTENCIA — abrir la app dos veces no puede duplicar
  it('correrlo de nuevo con el lastMaterializedAt actualizado no crea nada', () => {
    const now = d(2026, 3, 15);
    const first = materializeRecurring([template()], now);
    const second = materializeRecurring(
      [template({ lastMaterializedAt: first.updatedTemplates[0]!.lastMaterializedAt })],
      now,
    );
    expect(second.expenses).toHaveLength(0);
    expect(second.updatedTemplates).toHaveLength(0);
  });

  it('los ids son deterministas: dos devices generan el MISMO id y el merge los colapsa', () => {
    const a = materializeRecurring([template()], d(2026, 2, 15));
    const b = materializeRecurring([template()], d(2026, 2, 15));
    expect(a.expenses.map(e => e.id)).toEqual(b.expenses.map(e => e.id));
  });

  it('ignora plantillas pausadas', () => {
    const r = materializeRecurring([template({ isActive: false })], d(2026, 3, 15));
    expect(r.expenses).toHaveLength(0);
  });

  it('ignora plantillas borradas (tombstone)', () => {
    const r = materializeRecurring([template({ isDeleted: true })], d(2026, 3, 15));
    expect(r.expenses).toHaveLength(0);
  });

  it('sin grupo genera movimiento personal en vez de gasto de grupo', () => {
    const r = materializeRecurring([template({ groupId: '' })], d(2026, 2, 15));
    expect(r.expenses).toHaveLength(0);
    expect(r.personalEntries).toHaveLength(2);
    expect(r.personalEntries[0]!.kind).toBe('expense');
  });

  it('procesa varias plantillas de una', () => {
    const r = materializeRecurring(
      [template(), template({ id: 't2', description: 'Internet' })],
      d(2026, 2, 15),
    );
    expect(r.expenses).toHaveLength(4);
    expect(r.updatedTemplates).toHaveLength(2);
  });

  it('una plantilla que todavía no arrancó no genera nada', () => {
    const r = materializeRecurring(
      [template({ rule: { frequency: 'monthly', startDate: d(2027, 1, 1) } })],
      d(2026, 6, 1),
    );
    expect(r.expenses).toHaveLength(0);
  });

  it('respeta el endDate y deja de generar', () => {
    const r = materializeRecurring(
      [template({ rule: { frequency: 'monthly', startDate: d(2026, 1, 10), endDate: cuota(1) } })],
      d(2026, 12, 1),
    );
    expect(r.expenses).toHaveLength(2);
  });

  // RECUPERACIÓN — la app estuvo cerrada meses
  it('tras meses sin abrir la app aparecen TODOS los vencidos', () => {
    const r = materializeRecurring([template({ lastMaterializedAt: cuota(0) })], d(2026, 6, 15));
    expect(r.expenses).toHaveLength(5);
  });
});

describe('materializeRecurring — no resucita gastos borrados (defecto de QA)', () => {
  // Escenario cross-device: A materializa marzo y el usuario lo BORRA. B estuvo
  // offline con su plantilla sin avanzar, y al abrir regenera el mismo id. Si el
  // regenerado llevara `updatedAt: now`, le ganaría al tombstone y el gasto
  // revivía solo. Anclado al vencimiento, el borrado siempre gana.
  it('el updatedAt del gasto es la fecha del vencimiento, no el momento de correr', () => {
    const at = d(2026, 3, 10);
    const r = materializeRecurring([template()], d(2026, 3, 20));
    const marzo = r.expenses.find(e => e.date === at)!;

    expect(marzo.updatedAt).toBe(cuota(2));
  });

  it('regenerar el mismo vencimiento en otro momento da el MISMO updatedAt', () => {
    const a = materializeRecurring([template()], d(2026, 3, 20));
    const b = materializeRecurring([template()], d(2026, 9, 1)); // mucho después

    const at = d(2026, 3, 10);
    expect(a.expenses.find(e => e.date === at)!.updatedAt)
      .toBe(b.expenses.find(e => e.date === at)!.updatedAt);
  });

  it('un borrado posterior le gana al regenerado, pasando por el merge REAL', () => {
    const at = d(2026, 3, 10);
    // Device A materializa marzo y el usuario lo borra.
    const original = materializeRecurring([template()], d(2026, 3, 20))
      .expenses.find(e => e.date === at)!;
    const tombstone = { ...original, isDeleted: true, updatedAt: d(2026, 3, 15) };

    useExpenseStore.setState({ expenses: [tombstone] });

    // Device B, offline y con su plantilla sin avanzar, regenera meses después.
    const regenerado = materializeRecurring([template()], d(2026, 9, 1))
      .expenses.find(e => e.date === at)!;
    useExpenseStore.getState().mergeExpenses([regenerado]);

    const final = useExpenseStore.getState().expenses.find(e => e.id === original.id)!;
    expect(final.isDeleted).toBe(true); // el zombi NO revive
  });

  it('los movimientos personales siguen la misma regla', () => {
    const r = materializeRecurring([template({ groupId: '' })], d(2026, 3, 20));
    const at = d(2026, 3, 10);
    expect(r.personalEntries.find(e => e.date === at)!.updatedAt).toBe(cuota(2));
  });
});

describe('materializeRecurring — conserva el desglose de pagadores (defecto de QA)', () => {
  it('propaga payers a cada gasto generado', () => {
    const payers = [{ userId: 'ua', amount: 30000 }, { userId: 'ub', amount: 20000 }];
    const r = materializeRecurring([template({ payers })], d(2026, 2, 15));

    expect(r.expenses).toHaveLength(2);
    r.expenses.forEach(e => expect(e.payers).toEqual(payers));
  });

  it('sin desglose, el gasto generado tampoco lo lleva', () => {
    const r = materializeRecurring([template()], d(2026, 1, 15));
    expect(r.expenses[0]!.payers).toBeUndefined();
  });
});

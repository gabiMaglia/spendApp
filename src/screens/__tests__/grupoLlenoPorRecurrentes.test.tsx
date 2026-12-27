/**
 * T-369: un grupo que llega a 450 con recurrentes queda como uno llenado a
 * mano: no se archiva, se saldan y borran gastos, y se traspasa.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

import GroupDetailScreen from '@/app/groups/[id]';
import { applyDueRecurring } from '@/src/store/session';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { cierreDeGrupo, cierreParaTraspaso } from '@/src/services/grupoCerrado';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { cancelarRecurrente, pausarRecurrente, reanudarRecurrente } from '@/src/services/recurrentes';
import { cuotasEnEspera } from '@/src/services/recurrentesDelTraspaso';
import type { Expense, Group, RecurringExpense, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, useLocalSearchParams: () => ({ id: 'g1' }),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), startRelay: jest.fn(), deviceId: () => 'dev', announceGroupToContacts: jest.fn(),
}));

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);
const AHORA = d(2, 20);
const BANNER = 'traspaso-banner';

const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g1', name: 'Casa', memberIds: ['yo', 'ana'], miembros: {}, currency: 'ARS',
  createdAt: 0, createdById: 'yo', updatedAt: 0, isDeleted: false, ...over,
});
const gasto = (i: number) => ({
  id: `e${i}`, groupId: 'g1', description: `g${i}`, amount: 200, currency: 'ARS', paidById: 'ana',
  splitMode: 'equal', splits: [{ userId: 'yo', amount: 100 }, { userId: 'ana', amount: 100 }],
  category: 'other', date: i, createdAt: i, createdById: 'ana', updatedAt: i, isDeleted: false,
} as Expense);
const alquiler = {
  id: 'r1', groupId: 'g1', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'ana', splitMode: 'equal', memberIds: ['yo', 'ana'], category: 'other',
  rule: { frequency: 'monthly', startDate: d(1, 10) }, lastMaterializedAt: d(1, 10),
  isActive: true, createdAt: d(1, 10), createdById: 'ana', updatedAt: d(1, 10), isDeleted: false,
} as RecurringExpense;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(AHORA);
  useAuthStore.setState({ currentUser: { id: 'yo', name: 'Yo' } as User });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useGroupStore.setState({ groups: [grupo()] });
  useExpenseStore.setState({ expenses: Array.from({ length: 449 }, (_, i) => gasto(i)) });
  usePaymentStore.setState({ payments: [] });
  useRecurringStore.setState({ recurring: [alquiler] });
  applyDueRecurring(AHORA); // así se llena: la cuota de febrero es el gasto 450
});
afterEach(() => { jest.useRealTimers(); });

const nuevos = () => useGroupStore.getState().groups.filter(g => g.id !== 'g1');
const delGrupo = (id: string) => useExpenseStore.getState().expenses.filter(e => e.groupId === id && !e.isDeleted);
const cuotas = () => useExpenseStore.getState().expenses.filter(e => e.id.startsWith('rec_'));
const irA = (cuando: number) => jest.setSystemTime(cuando);
const traspasar = () => traspasarGrupo(useGroupStore.getState().groups.find(g => g.id === 'g1')!, 'traspaso', 'yo');

it('lleno por recurrentes: no se archiva, se puede saldar y borrar, y no genera más', () => {
  expect(delGrupo('g1')).toHaveLength(450);
  expect(cierreDeGrupo('g1', 'yo')).toBeNull();
  irA(d(4, 20));
  applyDueRecurring(d(4, 20));
  expect(delGrupo('g1')).toHaveLength(450);
});

it('el detalle muestra el mismo aviso y botón que al llegar a mano', () => {
  const r = render(<GroupDetailScreen />);
  expect(r.getByTestId(BANNER)).toBeTruthy();
  expect(r.getByText('groups.limit_blocked_detail')).toBeTruthy();

  fireEvent.press(r.getByText('groups.limit_warning_action'));
  fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));

  expect(nuevos()).toHaveLength(1);
});

it('las cuotas frenadas por el tope entran una sola vez, con su fecha, en el saldo que pasa', () => {
  irA(d(4, 20));
  applyDueRecurring(d(4, 20));
  expect(cuotas()).toHaveLength(1);

  const nuevo = traspasar();

  expect(cuotas().map(e => [e.groupId, e.date])).toEqual([['g1', d(2, 10)], ['g1', d(3, 10)], ['g1', d(4, 10)]]);
  // 449 de 100 y tres alquileres de 15000 que debo, en un solo arrastre.
  expect(delGrupo(nuevo.id).map(e => e.amount)).toEqual([449 * 100 + 3 * 15000]);

  irA(d(5, 20));
  applyDueRecurring(d(5, 20));
  expect(cuotas().slice(3).map(e => [e.groupId, e.date])).toEqual([[nuevo.id, d(5, 10)]]);
});

it('traspasar uno no pone al día a otro grupo lleno', () => {
  useGroupStore.setState({ groups: [grupo(), grupo({ id: 'g2', name: 'Otro' })] });
  useExpenseStore.setState({
    expenses: [...useExpenseStore.getState().expenses,
      ...Array.from({ length: 450 }, (_, i) => ({ ...gasto(i), id: `o${i}`, groupId: 'g2' }))],
  });
  useRecurringStore.setState({
    recurring: [...useRecurringStore.getState().recurring, { ...alquiler, id: 'r2', groupId: 'g2' }],
  });
  irA(d(3, 20));

  traspasar();

  expect(delGrupo('g2')).toHaveLength(450);
});

it('las cuotas que genera otro teléfono no lo archivan ni lo traban, y no se duplican', () => {
  const marzo = { ...cuotas()[0]!, id: `rec_r1_${d(3, 10)}`, date: d(3, 10), createdAt: d(3, 10), updatedAt: d(3, 10) };
  useExpenseStore.getState().mergeExpenses([cuotas()[0]!, marzo]);
  irA(d(3, 20));
  applyDueRecurring(d(3, 20));
  expect(delGrupo('g1')).toHaveLength(451);
  expect(cierreDeGrupo('g1', 'yo')).toBeNull();

  const nuevo = traspasar();

  expect(cuotas().map(e => e.id)).toEqual([`rec_r1_${d(2, 10)}`, marzo.id]);
  expect(delGrupo(nuevo.id).map(e => e.amount)).toEqual([449 * 100 + 2 * 15000]);
});

describe('D-2: frenar una plantilla en un grupo lleno carga antes lo vencido', () => {
  beforeEach(() => {
    useRecurringStore.setState({
      recurring: useRecurringStore.getState().recurring.map(t => ({ ...t, createdById: 'yo' })),
    });
    irA(d(4, 20));
  });

  it.each([
    ['cancelar', () => cancelarRecurrente('r1')],
    ['pausar y reanudar', () => { pausarRecurrente('r1'); reanudarRecurrente('r1'); }],
  ])('%s', (_caso, frenar) => {
    frenar();

    expect(cuotas().map(e => e.date)).toEqual([d(2, 10), d(3, 10), d(4, 10)]);
    const nuevo = traspasar();
    expect(delGrupo(nuevo.id).map(e => e.amount)).toEqual([449 * 100 + 3 * 15000]);
  });
});

describe('la hoja de traspaso avisa de las cuotas en espera', () => {
  const LINEA = /groups\.traspaso_cuotas_en_espera/;
  const abrir = () => {
    const r = render(<GroupDetailScreen />);
    fireEvent.press(r.getByText('groups.limit_warning_action'));
    return r;
  };
  const casa = () => useGroupStore.getState().groups[0]!;

  it('cuenta las que se van a cargar, sin las que ya llegaron', () => {
    irA(d(4, 20));
    expect(cuotasEnEspera(casa(), d(4, 20))).toBe(2);
    const marzo = { ...cuotas()[0]!, id: `rec_r1_${d(3, 10)}`, date: d(3, 10) };
    useExpenseStore.getState().mergeExpenses([marzo]);
    expect(cuotasEnEspera(casa(), d(4, 20))).toBe(1);
  });

  it('muestra la línea cuando las hay', () => {
    irA(d(4, 20));
    expect(abrir().getByText(LINEA)).toHaveTextContent(/"count":2/);
  });

  it('no la muestra sin cuotas pendientes', () => {
    expect(abrir().queryByText(LINEA)).toBeNull();
  });
});

describe('archivado por límite sin marca: puede estar ya traspasado desde 1.0.9', () => {
  const trabado = (nombre: string, plantilla: Partial<RecurringExpense>) => {
    useGroupStore.setState({ groups: [grupo({ name: nombre }), grupo({ id: 'g2', name: 'Casa (2)', createdAt: AHORA })] });
    useRecurringStore.setState({ recurring: [{ ...alquiler, ...plantilla }] });
    useArchiveStore.getState().setArchived('g1', true, 'limit');
  };

  it.each([
    ['la plantilla se mudó (QA)', 'Casa', { groupId: 'g2' }],
    ['renombrado y con la plantilla de vuelta', 'Depto', { isActive: false }],
  ])('no se ofrece traspasar: %s', (_caso, nombre, plantilla) => {
    trabado(nombre, plantilla);

    const r = render(<GroupDetailScreen />);

    expect(r.queryByTestId(BANNER)).toBeNull();
    expect(r.queryByTestId('traspaso-manual-btn')).toBeNull();
    expect(cierreParaTraspaso('g1', 'yo')).toBe('archivado');
  });
});

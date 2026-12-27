/**
 * T-369: un grupo que llega a 450 sólo con recurrentes se archiva solo; desde
 * ahí se tiene que poder traspasar, una sola vez.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

import GroupDetailScreen from '@/app/groups/[id]';
import { applyDueRecurring } from '@/src/store/session';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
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
const delGrupo = (id: string) => useExpenseStore.getState().expenses.filter(e => e.groupId === id);
/** Lo que llega del teléfono que traspasó primero; su grupo nuevo todavía no. */
const llegaElTraspaso = () => act(() => {
  useGroupStore.setState({ groups: [grupo({ supersededByGroupId: 'g-del-otro', updatedAt: AHORA })] });
});

it('el camino real lo deja archivado por límite, con 450 gastos y sin traspaso', () => {
  expect(useArchiveStore.getState().archiveReason('g1')).toBe('limit');
  expect(delGrupo('g1')).toHaveLength(450);
  expect(nuevos()).toHaveLength(0);
});

it('el detalle lo explica y ofrece traspasar; confirmar crea un solo grupo con el recurrente', () => {
  const r = render(<GroupDetailScreen />);
  expect(r.getByTestId(BANNER)).toBeTruthy();
  expect(r.getByText('groups.limit_blocked_hint')).toBeTruthy();
  expect(r.getByTestId('traspaso-manual-btn')).toBeTruthy();

  fireEvent.press(r.getByText('groups.limit_warning_action'));
  fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));

  expect(nuevos()).toHaveLength(1);
  const [nuevo] = nuevos();
  expect(useGroupStore.getState().groups.find(g => g.id === 'g1')!.supersededByGroupId).toBe(nuevo!.id);
  expect(delGrupo(nuevo!.id).filter(e => e.id.startsWith('tra_'))).toHaveLength(1);
  expect(useRecurringStore.getState().recurring.filter(x => !x.isDeleted).map(x => x.groupId)).toEqual([nuevo!.id]);
});

it('la cuota siguiente cae en el grupo nuevo y el viejo no crece más', () => {
  const r = render(<GroupDetailScreen />);
  fireEvent.press(r.getByTestId('traspaso-manual-btn'));
  fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));

  act(() => { applyDueRecurring(d(3, 20)); });

  expect(delGrupo('g1')).toHaveLength(450);
  expect(delGrupo(nuevos()[0]!.id).filter(e => e.id.startsWith('rec_'))).toHaveLength(1);
});

it('antes de traspasar, el recurrente ya no suma en el grupo lleno', () => {
  applyDueRecurring(d(5, 20));
  expect(delGrupo('g1')).toHaveLength(450);
});

it('si ya lo traspasó otro teléfono, no se ofrece', () => {
  const r = render(<GroupDetailScreen />);
  llegaElTraspaso();
  expect(r.queryByTestId(BANNER)).toBeNull();
  expect(r.queryByTestId('traspaso-manual-btn')).toBeNull();
});

it('con la hoja abierta y llega el traspaso ajeno, confirmar no crea otro', () => {
  const r = render(<GroupDetailScreen />);
  fireEvent.press(r.getByTestId('traspaso-manual-btn'));
  llegaElTraspaso();
  fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));
  expect(nuevos()).toHaveLength(0);
});

it('archivado a mano no ofrece traspaso', () => {
  useArchiveStore.setState({ archivedIds: ['g1'], reasons: { g1: 'manual' } });
  const r = render(<GroupDetailScreen />);
  expect(r.queryByTestId(BANNER)).toBeNull();
  expect(r.queryByTestId('traspaso-manual-btn')).toBeNull();
});

import React from 'react';
import { ScrollView } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

import GroupDetailScreen from '@/app/groups/[id]';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { TimelineDeGrupo } from '@/src/screens/groupDetail/components/TimelineDeGrupo';
import { formatMoney } from '@/src/constants/currencies';

/** T-320 (EXP-5): el detalle de grupo monta y verifica una ventana que crece. */

const mockRevisados: string[] = [];
jest.mock('@/src/sync/confianza/trustCheck', () => ({
  checkRecord: (_k: string, r: { id: string }) => {
    mockRevisados.push(r.id);
    return r.id === 'e40' ? 'invalida' : 'valida';
  },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(), announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, useLocalSearchParams: () => ({ id: 'g0' }),
}));

const gasto = (i: number) => ({
  id: `e${i}`, groupId: 'g0', description: `Gasto ${i}.`, amount: 200, currency: 'ARS', paidById: 'u1',
  splitMode: 'equal', splits: [{ userId: 'u0', amount: 100 }, { userId: 'u1', amount: 100 }],
  category: 'other', date: i * 1000, createdAt: i * 1000, createdById: 'u1', updatedAt: 0, isDeleted: false,
});

beforeEach(() => {
  jest.useFakeTimers();
  mockRevisados.length = 0;
  useAuthStore.setState({ currentUser: { id: 'u0', name: 'Yo', authProvider: 'guest' } as never });
  useUserStore.setState({ users: [{ id: 'u0', name: 'Yo' }, { id: 'u1', name: 'Ana' }] as never });
  useGroupStore.setState({ groups: [{
    id: 'g0', name: 'Casa', memberIds: ['u0', 'u1'], currency: 'ARS', miembros: {},
    createdById: 'u0', createdAt: 0, updatedAt: 0, isDeleted: false,
  }] as never });
  usePaymentStore.setState({ payments: [] });
  useExpenseStore.setState({ expenses: Array.from({ length: 100 }, (_, i) => gasto(i)) as never });
});
afterEach(() => { jest.useRealTimers(); });

const vaciarCola = () => act(() => { jest.advanceTimersByTime(1000); });
type Tree = ReturnType<typeof render>;
const filas = (tree: Tree) => tree.queryAllByText(/^Gasto \d+\.$/).length;
/** Scroll con `resto` puntos por debajo del borde visible. */
const scrollA = (tree: Tree, resto: number) => act(() => {
  fireEvent.scroll(tree.UNSAFE_getAllByType(ScrollView)[0]!, { nativeEvent: {
    contentOffset: { x: 0, y: 3000 - 800 - resto }, contentSize: { width: 400, height: 3000 },
    layoutMeasurement: { width: 400, height: 800 },
  } });
});

it('al entrar monta y verifica 30 filas, no las 100', () => {
  const tree = render(<GroupDetailScreen />);
  vaciarCola();

  expect(filas(tree)).toBe(30);
  expect(mockRevisados).toHaveLength(30);
  expect(tree.queryByText('Gasto 99.')).not.toBeNull();
});

it('el total y la cantidad del historial no dependen de lo dibujado', () => {
  const tree = render(<GroupDetailScreen />);

  expect(tree.getAllByText(formatMoney(100 * 100, 'ARS')).length).toBeGreaterThan(0);
  expect(tree.UNSAFE_getByType(TimelineDeGrupo).props.total).toBe(100);
});

it('crece al acercarse al final, y sólo ahí; las filas nuevas se verifican y se marcan', () => {
  const tree = render(<GroupDetailScreen />);
  vaciarCola();

  scrollA(tree, 2000);
  expect(filas(tree)).toBe(30);

  scrollA(tree, 100);
  expect(filas(tree)).toBe(60);
  scrollA(tree, 100);
  vaciarCola();
  expect(filas(tree)).toBe(90);
  expect(mockRevisados).toContain('e40');
  expect(tree.queryAllByText('trust.badge').length).toBeGreaterThan(0);
  // Ya revisadas, no se repiten.
  expect(new Set(mockRevisados).size).toBe(mockRevisados.length);
});

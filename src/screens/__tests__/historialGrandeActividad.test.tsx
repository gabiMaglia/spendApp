import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

import ActivityScreen from '@/app/(tabs)/activity';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';

/** T-320 (EXP-1): Actividad verifica sólo lo que muestra. */

const mockRevisados: string[] = [];
jest.mock('@/src/sync/confianza/trustCheck', () => ({
  checkRecord: (_k: string, r: { id: string }) => { mockRevisados.push(r.id); return 'valida'; },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(), announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useLocalSearchParams: () => ({}) }));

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

it('con 100 gastos sólo verifica las 30 filas que se muestran', () => {
  render(<ActivityScreen />);
  vaciarCola();

  expect(mockRevisados).toHaveLength(30);
  expect(mockRevisados).toContain('e99');
  expect(mockRevisados).not.toContain('e0');
});

it('la búsqueda mira todo el historial y verifica la fila que aparece', () => {
  const tree = render(<ActivityScreen />);
  vaciarCola();
  mockRevisados.length = 0;

  const buscador = tree.UNSAFE_root.findAll((n: { props: Record<string, unknown> }) => typeof n.props.onChangeText === 'function')[0]!;
  act(() => { fireEvent(buscador, 'changeText', 'Gasto 7.'); });
  vaciarCola();

  expect(mockRevisados).toEqual(['e7']);
});

import React from 'react';
import { act, render } from '@testing-library/react-native';
import GroupDetailScreen from '@/app/groups/[id]';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useAuthStore } from '@/src/store/authStore';
import type { Expense, Group, User } from '@/src/types/models';

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'g1' }),
}));

const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g1', name: 'Asado', memberIds: ['ana', 'beto'], currency: 'ARS',
  createdAt: 0, createdById: 'ana', updatedAt: 0, isDeleted: false, ...over,
} as Group);

const gasto = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g1', description: 'Nafta', amount: 100_000, currency: 'ARS',
  paidById: 'ana', splits: [{ userId: 'ana', amount: 50_000 }, { userId: 'beto', amount: 50_000 }],
  splitMode: 'equal', category: 'transport', date: 0, createdAt: 0, createdById: 'ana',
  updatedAt: 0, isDeleted: false, ...over,
} as Expense);

const persona = (id: string, name: string): User =>
  ({ id, name, createdAt: 0, updatedAt: 0, isDeleted: false }) as User;

beforeEach(() => {
  useAuthStore.setState({ currentUser: persona('ana', 'Ana') });
  useGroupStore.setState({ groups: [grupo()] });
  usePaymentStore.setState({ payments: [] });
  useExpenseStore.setState({ expenses: [gasto({ paidById: 'beto' })] });
  useUserStore.setState({ users: [persona('ana', 'Ana'), persona('beto', 'Beto')] });
});

/** T-364: un nombre que cambia se ve sin que la pantalla se repinte por otra cosa. */
describe('nombres al día en el detalle del grupo', () => {
  it('el renombre llega a la fila del gasto', () => {
    const r = render(<GroupDetailScreen />);
    expect(r.queryAllByText(/^Beto/).length).toBeGreaterThan(0);
    act(() => { useUserStore.getState().addOrUpdateUser(persona('beto', 'Roberto')); });
    expect(r.queryAllByText(/^Beto/).length).toBe(0);
    expect(r.queryAllByText(/Roberto ·/).length).toBeGreaterThan(0);
  });
});

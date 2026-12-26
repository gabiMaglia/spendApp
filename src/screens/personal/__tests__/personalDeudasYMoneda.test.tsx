import React from 'react';
import { render, within } from '@testing-library/react-native';
import PersonalScreen from '@/app/(tabs)/index';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useUserStore } from '@/src/store/userStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { formatMoney } from '@/src/constants/currencies';
import type { FxCache } from '@/src/services/fx';
import type { Expense, Group, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(), announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useLocalSearchParams: () => ({}) }));
let mockCache: FxCache | null = null;
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'),
  readCache: () => mockCache,
  ensureRates: () => Promise.resolve(mockCache),
}));

const ANA = { id: 'ana', name: 'Ana' } as User;
const grupo = {
  id: 'rio', name: 'rio', memberIds: ['ana', 'beto'], currency: 'BRL', miembros: {},
  createdAt: 1, updatedAt: 1, isDeleted: false, createdById: 'ana',
} as Group;
const cena = {
  id: 'g1', groupId: 'rio', description: 'cena', amount: 100_000, currency: 'BRL', paidById: 'ana',
  splits: [{ userId: 'ana', amount: 50_000 }, { userId: 'beto', amount: 50_000 }],
  splitMode: 'equal', category: 'other', date: 1, createdAt: 1, updatedAt: 1, createdById: 'ana', isDeleted: false,
} as Expense;

beforeEach(() => {
  mockCache = { base: 'USD', rates: { USD: 1, ARS: 1000, BRL: 5 }, fetchedAt: 1, nextUpdateAt: 0 };
  useSettingsStore.setState({ skin: 'default', displayCurrency: 'ARS' });
  useAuthStore.setState({ currentUser: ANA });
  useUserStore.setState({ users: [ANA] });
  useGroupStore.setState({ groups: [grupo] });
  useExpenseStore.setState({ expenses: [cena] });
  usePaymentStore.setState({ payments: [] });
  usePersonalStore.setState({ entries: [], budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
});

describe('Personal con deudas en otra moneda (T-313, PLA-9)', () => {
  it('500 BRL que me deben se muestran convertidos, no como 0', () => {
    const r = render(<PersonalScreen />);
    // 500 BRL = 100 USD = 100.000 ARS
    expect(within(r.getByTestId('saldo-neto')).getByTestId('saldo-neto-monto').props.children)
      .toBe(formatMoney(10_000_000, 'ARS'));
  });

  it('sin cotización avisa lo que queda afuera', () => {
    mockCache = null;
    const r = render(<PersonalScreen />);
    return r.findByTestId('owed-BRL').then(fila => {
      expect(within(fila).getByText(formatMoney(50_000, 'BRL'))).toBeTruthy();
    });
  });

  it('presupuesto en otra moneda sin cotización: avisa en vez de sumar 0', async () => {
    mockCache = null;
    usePersonalStore.setState({ budget: { currency: 'USD', monthlyAmount: 1000, includeOwedToMe: false } });
    const r = render(<PersonalScreen />);
    expect(await r.findByTestId('budget-USD')).toBeTruthy();
    expect(r.getByText(/personal\.budget_no_rate/)).toBeTruthy();
  });
});

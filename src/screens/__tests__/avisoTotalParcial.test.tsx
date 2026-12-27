import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { NavigationContext } from '@react-navigation/native';
import GroupsScreen from '@/app/(tabs)/groups';
import FriendsScreen from '@/app/(tabs)/friends';
import PersonalScreen from '@/app/(tabs)/index';
import { ensureRates } from '@/src/services/fx';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { usePersonalStore } from '@/src/store/personalStore';
import type { Expense, Group, User } from '@/src/types/models';

/** T-340: un total al que le falta una moneda lo dice, en Grupos y en Amigos. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), navigate: jest.fn() }, useLocalSearchParams: () => ({}) }));
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'),
  readCache: () => null,
  ensureRates: jest.fn(),
}));
const cotizar = ensureRates as jest.Mock;

const grupo = (id: string, currency: string): Group => ({
  id, name: id, memberIds: ['ana', 'beto'], currency, miembros: {},
  createdAt: 0, createdById: 'ana', updatedAt: 0, isDeleted: false,
} as Group);

const gasto = (id: string, groupId: string, currency: string, paga: string): Expense => ({
  id, groupId, description: id, amount: 2000, currency, paidById: paga, splitMode: 'equal',
  splits: [{ userId: 'ana', amount: 1000, isPaid: false }, { userId: 'beto', amount: 1000, isPaid: false }],
  category: 'food', date: 0, createdAt: 0, createdById: paga, updatedAt: 0, isDeleted: false,
} as Expense);

beforeEach(() => {
  cotizar.mockReset().mockResolvedValue(null);
  useSettingsStore.setState({ displayCurrency: 'ARS' });
  useAuthStore.setState({ currentUser: { id: 'ana', name: 'Ana' } as User });
  useGroupStore.setState({ groups: [grupo('g1', 'EUR'), grupo('g2', 'USD')] });
  useArchiveStore.setState({ archivedIds: [] });
  usePaymentStore.setState({ payments: [] });
  useExpenseStore.setState({ expenses: [gasto('e1', 'g1', 'EUR', 'ana'), gasto('e2', 'g2', 'USD', 'beto')] });
});

describe.each([['Grupos', GroupsScreen], ['Amigos', FriendsScreen]])('%s', (_n, Pantalla) => {
  it('avisa lo que te deben y lo que debés sin cotización, y se puede cerrar', async () => {
    const r = render(<Pantalla />);

    expect(await r.findByTestId('owed-EUR')).toBeTruthy();
    expect(r.getByTestId('owing-USD')).toBeTruthy();

    fireEvent.press(r.getByText('fx.close'));
    expect(r.queryByTestId('owed-EUR')).toBeNull();
  });

  it('no avisa mientras la cotización está en camino', () => {
    cotizar.mockReturnValue(new Promise(() => {}));
    expect(render(<Pantalla />).queryByTestId('owed-EUR')).toBeNull();
  });

  it('no avisa si todo está en la moneda de pantalla', async () => {
    useExpenseStore.setState({ expenses: [] });
    const r = render(<Pantalla />);
    await act(async () => {});
    expect(r.queryByText('fx.partial_title')).toBeNull();
  });

  it('en el lado sin deuda no lista la moneda en cero (T-351)', async () => {
    const r = render(<Pantalla />);
    await r.findByTestId('owed-EUR');
    expect(r.queryByTestId('owing-EUR')).toBeNull();
    expect(r.queryByTestId('owed-USD')).toBeNull();
  });
});

it('con la pestaña sin foco no salta encima de otra pantalla', async () => {
  const navegacion = { isFocused: () => false, addListener: () => () => {} };
  const r = render(
    <NavigationContext.Provider value={navegacion as never}><GroupsScreen /></NavigationContext.Provider>,
  );
  await waitFor(() => expect(cotizar).toHaveBeenCalled());
  await act(async () => {});
  expect(r.queryByTestId('owed-EUR')).toBeNull();
});

describe('Personal (T-351)', () => {
  beforeEach(() => {
    usePersonalStore.setState({ entries: [{
      id: 'p1', kind: 'expense', description: 'x', amount: 500, currency: 'USD',
      category: 'other', date: Date.now(), createdAt: 0, updatedAt: 0, isDeleted: false,
    }] as never });
  });
  afterEach(() => { usePersonalStore.setState({ entries: [] }); });

  it('no avisa un total parcial mientras la cotización está en camino', () => {
    cotizar.mockReturnValue(new Promise(() => {}));
    expect(render(<PersonalScreen />).queryByText('fx.partial_title')).toBeNull();
  });

  it('con la pestaña sin foco no salta encima de otra pantalla (T-381)', async () => {
    const navegacion = { isFocused: () => false, addListener: () => () => {} };
    const r = render(
      <NavigationContext.Provider value={navegacion as never}><PersonalScreen /></NavigationContext.Provider>,
    );
    await waitFor(() => expect(cotizar).toHaveBeenCalled());
    await act(async () => {});
    expect(r.queryByTestId('unconverted-USD')).toBeNull();
  });

  it('si la cotización no llega, avisa', async () => {
    const r = render(<PersonalScreen />);
    expect(await r.findByTestId('unconverted-USD')).toBeTruthy();
  });
});

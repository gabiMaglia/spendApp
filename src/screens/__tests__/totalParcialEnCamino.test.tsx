import React from 'react';
import { render, within } from '@testing-library/react-native';
import GroupsScreen from '@/app/(tabs)/groups';
import PersonalScreen from '@/app/(tabs)/index';
import { formatMoney } from '@/src/constants/currencies';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { usePersonalStore } from '@/src/store/personalStore';
import type { Expense, Group, User } from '@/src/types/models';

/**
 * T-351 (B1 de QA): mientras la cotización está en camino, una cifra que la
 * necesita muestra «--», nunca un total al que le falta esa parte.
 */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), navigate: jest.fn() }, useLocalSearchParams: () => ({}) }));
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'),
  readCache: () => null,
  ensureRates: () => new Promise(() => {}),
}));

type Pantalla = ReturnType<typeof render>;

/** El primer monto (o «--») del bloque que encabeza esa etiqueta. */
function cifra(r: Pantalla, etiqueta: string): string {
  let nodo = r.getByText(etiqueta);
  for (;;) {
    nodo = nodo.parent!;
    const montos = within(nodo).queryAllByText(/\d|^--$/);
    if (montos.length) return [montos[0].props.children].flat().join('');
  }
}

const personal = (kind: 'expense' | 'income', currency: string, amount: number) => ({
  id: `${kind}-${currency}`, kind, description: 'x', amount, currency,
  category: 'other', date: Date.now(), createdAt: 0, updatedAt: 0, isDeleted: false,
});

/** Gasto de grupo en USD de este mes, a medias; si paga beto, yo (ana) le debo. */
function gastoEnDolares(paga = 'beto') {
  useGroupStore.setState({ groups: [{
    id: 'g1', name: 'g1', memberIds: ['ana', 'beto'], currency: 'USD', miembros: {},
    createdAt: 0, createdById: 'ana', updatedAt: 0, isDeleted: false,
  } as Group] });
  useExpenseStore.setState({ expenses: [{
    id: 'e1', groupId: 'g1', description: 'e1', amount: 2000, currency: 'USD', paidById: paga,
    splitMode: 'equal', splits: [{ userId: 'ana', amount: 1000 }, { userId: 'beto', amount: 1000 }],
    category: 'food', date: Date.now(), createdAt: 0, createdById: paga, updatedAt: 0, isDeleted: false,
  } as Expense] });
}

const conPresupuesto = () => usePersonalStore.setState({
  budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false },
});

beforeEach(() => {
  useSettingsStore.setState({ displayCurrency: 'ARS' });
  useAuthStore.setState({ currentUser: { id: 'ana', name: 'Ana' } as User });
  useGroupStore.setState({ groups: [] });
  useArchiveStore.setState({ archivedIds: [] });
  useExpenseStore.setState({ expenses: [] });
  usePaymentStore.setState({ payments: [] });
  usePersonalStore.setState({ entries: [], budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
});

const entradas = (...e: object[]) => usePersonalStore.setState({ entries: e as never });

describe('Personal', () => {
  it('el caso de QA: un gasto de US$5 no se muestra como Personal $0', () => {
    entradas(personal('expense', 'USD', 500));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.summary_personal')).toBe('--');
    expect(cifra(r, 'personal.summary_income')).toBe(`+${formatMoney(0, 'ARS')}`);
    expect(cifra(r, 'personal.summary_groups')).toBe(formatMoney(0, 'ARS'));
  });

  it('el ingreso que necesita cotización espera; los gastos en pesos se ven', () => {
    entradas(personal('income', 'USD', 500), personal('expense', 'ARS', 700));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.summary_income')).toBe('--');
    expect(cifra(r, 'personal.summary_personal')).toBe(formatMoney(700, 'ARS'));
  });

  it('«En grupos» espera; «Personal» no', () => {
    gastoEnDolares('ana');
    entradas(personal('expense', 'ARS', 700));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.summary_groups')).toBe('--');
    expect(cifra(r, 'personal.summary_personal')).toBe(formatMoney(700, 'ARS'));
  });

  it('el disponible tras saldar espera', () => {
    gastoEnDolares();
    useExpenseStore.setState(s => ({ expenses: [...s.expenses, {
      ...s.expenses[0]!, id: 'e2', currency: 'ARS', date: 0,
    } as Expense] }));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.available_after_debts')).toBe('--');
  });

  it('presupuesto: gastado, disponible, barra y leyenda esperan', () => {
    conPresupuesto();
    entradas(personal('expense', 'USD', 500));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.spent')).toBe('--');
    expect(cifra(r, 'personal.available')).toBe('--');
    expect(r.getByTestId('budget-caption').props.children).toBe('--');
  });

  it('presupuesto: un ingreso sin cotizar frena el disponible, no el gastado', () => {
    conPresupuesto();
    entradas(personal('income', 'USD', 500), personal('expense', 'ARS', 700));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.spent')).toBe(formatMoney(700, 'ARS'));
    expect(cifra(r, 'personal.available')).toBe('--');
  });

  it('sin nada que convertir, todo se ve desde el principio', () => {
    conPresupuesto();
    entradas(personal('expense', 'ARS', 700));
    const r = render(<PersonalScreen />);
    expect(cifra(r, 'personal.spent')).toBe(formatMoney(700, 'ARS'));
    expect(r.queryByText('--')).toBeNull();
  });
});

describe('Grupos', () => {
  it('el saldo neto espera, sin decir «saldado»', () => {
    gastoEnDolares();
    const r = render(<GroupsScreen />);
    expect(within(r.getByTestId('saldo-neto')).queryByText('common.settled')).toBeNull();
    expect(within(r.getByTestId('saldo-neto')).getAllByText('--').length).toBeGreaterThan(0);
  });
});

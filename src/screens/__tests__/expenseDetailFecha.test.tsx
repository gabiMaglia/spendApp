import React from 'react';
import { render } from '@testing-library/react-native';
import ExpenseDetailScreen from '@/app/expense/[id]';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import type { Expense, User } from '@/src/types/models';

/** T-321 (EXP-8): la fecha del detalle sigue al idioma de la app. */

let mockIdioma = 'es';
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: mockIdioma } }),
  initReactI18next: { type: '3rdParty', init: jest.fn() },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ id: 'e1' }),
}));

const FECHA = Date.UTC(2026, 11, 26, 15);

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: 'ua', name: 'Ana' } as User });
  useExpenseStore.setState({ expenses: [{
    id: 'e1', groupId: 'g1', description: 'Carne', amount: 20000, currency: 'ARS',
    paidById: 'ua', splitMode: 'equal', splits: [{ userId: 'ua', amount: 20000 }],
    category: 'food', date: FECHA, createdAt: 0, createdById: 'ua', updatedAt: 0, isDeleted: false,
  } as Expense] });
});

it.each([
  ['es', /26 de diciembre de 2026/],
  ['en', /December 26, 2026/],
  ['pt', /26 de dezembro de 2026/],
])('en %s la fecha sale en ese idioma', (idioma, esperada) => {
  mockIdioma = idioma;
  expect(render(<ExpenseDetailScreen />).getAllByText(esperada).length).toBeGreaterThan(0);
});

it('al cambiar de idioma con el detalle abierto, la fecha se actualiza', () => {
  mockIdioma = 'es';
  const r = render(<ExpenseDetailScreen />);

  mockIdioma = 'en';
  r.rerender(<ExpenseDetailScreen />);

  expect(r.getAllByText(/December 26, 2026/).length).toBeGreaterThan(0);
});

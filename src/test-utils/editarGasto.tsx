import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';
import NewExpenseScreen from '@/app/expense/new';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import type { Expense, Group, User } from '@/src/types/models';

/**
 * Edición de un gasto montada entera (`app/expense/new.tsx`). Cada test declara
 * sus `jest.mock` (expo-router con `expenseId: 'e1'`, supabase, relayEngine).
 */

export const grupo = (ids: string[]): Group => ({
  id: 'g1', name: 'Viaje', memberIds: ids, currency: 'ARS',
  miembros: {}, createdAt: 0, createdById: 'ua', updatedAt: 0, isDeleted: false,
});

export const partes = (...p: [string, number][]) => p.map(([userId, amount]) => ({ userId, amount, isPaid: userId === 'ua' }));

export const gasto = (o: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g1', description: 'Cena', amount: 100000, currency: 'ARS', paidById: 'ua',
  splitMode: 'equal', splits: partes(['ua', 50000], ['ub', 50000]),
  category: 'food', date: Date.UTC(2026, 0, 10), createdAt: 0, createdById: 'ua', updatedAt: 1, isDeleted: false, ...o,
});

export function abrir(e: Expense, miembros: string[], skin: 'aero' | 'default') {
  useSettingsStore.setState({ skin });
  useAuthStore.setState({ currentUser: { id: 'ua', name: 'Ana' } as User, isPro: false });
  useGroupStore.setState({ groups: [grupo(miembros)] });
  useExpenseStore.setState({ expenses: [e] });
  useUserStore.setState({ users: ['ua', 'ub', 'uc'].map(id => ({ id, name: `nombre-${id}` }) as User) });
  useGroupKeyStore.setState({ keys: [] });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const r = render(<NewExpenseScreen />);
  const aero = skin === 'aero';
  return {
    r,
    describir: () => fireEvent.changeText(r.getByDisplayValue('Cena'), 'Cena con postre'),
    monto: (v: string) => fireEvent.changeText(r.getByDisplayValue(/^1\.?000(,00)?$/), v),
    abrirReparto: () => { if (aero) fireEvent.press(r.getByTestId('frase-reparto')); },
    abrirPagadores: () => { if (aero) fireEvent.press(r.getByTestId('frase-pagador')); },
    guardar: () => {
      fireEvent.press(r.getByTestId('expense-save-btn'));
      return useExpenseStore.getState().expenses[0]!;
    },
  };
}

export const nucleo = (e: Expense) => ({
  paidById: e.paidById, payers: e.payers, splitMode: e.splitMode, splits: e.splits,
});
export const montos = (e: Expense) => Object.fromEntries(e.splits.map(s => [s.userId, s.amount]));

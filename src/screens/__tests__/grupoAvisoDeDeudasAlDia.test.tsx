import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

import GroupDetailScreen from '@/app/groups/[id]';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { restaurarAlias } from '@/src/store/identityAlias';
import { formatMoney } from '@/src/constants/currencies';

/** T-320: el aviso de deudas al borrar el grupo nunca sale de un cálculo viejo. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(), announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, useLocalSearchParams: () => ({ id: 'g0' }),
}));
// Con los parámetros a la vista: el texto del aviso viaja en `lineas`.
const mockT = (k: string, o?: object) => (o ? `${k}:${JSON.stringify(o)}` : k);
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'es' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const grupo = (memberIds: string[]) => ({
  id: 'g0', name: 'Casa', memberIds, currency: 'ARS', miembros: {},
  createdById: 'u0', createdAt: 0, updatedAt: 0, isDeleted: false,
});
const gasto = (id: string, amount: number) => ({
  id, groupId: 'g0', description: id, amount, currency: 'ARS', paidById: 'u0',
  splitMode: 'equal', splits: [{ userId: 'u0', amount: amount / 2 }, { userId: 'u1', amount: amount / 2 }],
  category: 'other', date: 1, createdAt: 1, createdById: 'u0', updatedAt: 0, isDeleted: false,
});
const sesion = (id: string) => useAuthStore.setState({ currentUser: { id, name: id, authProvider: 'guest' } as never });

beforeEach(() => {
  sesion('u0');
  restaurarAlias([]);
  useUserStore.setState({ users: ['u0', 'u1', 'vieja'].map(id => ({ id, name: id })) as never });
  useGroupStore.setState({ groups: [grupo(['u0', 'u1'])] as never });
  useExpenseStore.setState({ expenses: [gasto('a', 2000)] as never });
  usePaymentStore.setState({ payments: [] });
});

/** Abre el menú, toca «borrar grupo», devuelve el cuerpo del aviso y lo cierra. */
function aviso(tree: ReturnType<typeof render>): string {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  fireEvent.press(tree.getByTestId('group-options'));
  fireEvent.press(tree.getByText('group_detail.delete_group'));
  const cuerpo = String(alerta.mock.calls[0]?.[1]);
  alerta.mockRestore();
  return cuerpo;
}
const monto = (n: number) => formatMoney(n, 'ARS');

it('sigue a los gastos', () => {
  const tree = render(<GroupDetailScreen />);
  expect(aviso(tree)).toContain(monto(1000));
  act(() => { useExpenseStore.setState({ expenses: [gasto('a', 2000), gasto('b', 4000)] as never }); });
  expect(aviso(tree)).toContain(monto(3000));
});

it('sigue a los pagos', () => {
  const tree = render(<GroupDetailScreen />);
  expect(aviso(tree)).toContain(monto(1000));
  act(() => { usePaymentStore.setState({ payments: [{
    id: 'p', groupId: 'g0', fromUserId: 'u1', toUserId: 'u0', amount: 400, currency: 'ARS',
    date: 2, createdAt: 2, createdById: 'u1', updatedAt: 0, isDeleted: false,
  }] as never }); });
  expect(aviso(tree)).toContain(monto(600));
});

it('sigue a los miembros', () => {
  const tree = render(<GroupDetailScreen />);
  expect(aviso(tree)).toContain('delete_body_with_debts');
  act(() => { useGroupStore.setState({ groups: [grupo(['u0'])] as never }); });
  expect(aviso(tree)).not.toContain('delete_body_with_debts');
});

it('sigue a los alias', () => {
  useGroupStore.setState({ groups: [grupo(['u0', 'u1', 'vieja'])] as never });
  useExpenseStore.setState({ expenses: [{ ...gasto('a', 2000), paidById: 'vieja',
    splits: [{ userId: 'u0', amount: 1000 }, { userId: 'vieja', amount: 1000 }] }] as never });
  const tree = render(<GroupDetailScreen />);
  expect(aviso(tree)).toContain('delete_body_with_debts'); // u0 le debe a «vieja»
  act(() => { restaurarAlias(['vieja']); }); // «vieja» soy yo: no hay deuda conmigo mismo
  expect(aviso(tree)).not.toContain('delete_body_with_debts');
});

it('sigue a la cuenta activa, sin que cambie ningún dato', () => {
  // Las dos cuentas tienen al dueño como alias; «vieja» sólo es alias de u0.
  sesion('u0');
  restaurarAlias(['duenio', 'vieja']);
  sesion('u1');
  restaurarAlias(['duenio']);
  useGroupStore.setState({ groups: [{ ...grupo(['u0', 'u1', 'vieja']), createdById: 'duenio' }] as never });
  useExpenseStore.setState({ expenses: [{ ...gasto('a', 2000), paidById: 'vieja',
    splits: [{ userId: 'u1', amount: 1000 }, { userId: 'vieja', amount: 1000 }] }] as never });
  const tree = render(<GroupDetailScreen />);
  expect(aviso(tree)).toContain('\\"to\\":\\"vieja');
  act(() => { sesion('u0'); });
  expect(aviso(tree)).toContain('\\"to\\":\\"u0');
});

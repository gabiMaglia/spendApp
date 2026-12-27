import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import SettleNewScreen from '@/app/settle/new';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import type { Expense, Group, User } from '@/src/types/models';

/** T-358: la tarjeta «Para:» dice a quién se le va a pagar de verdad. */

// Con `count` a la vista: la clave sola no distingue «2 personas» de «3».
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k}:${o.count}`),
    i18n: { language: 'es' },
  }),
  initReactI18next: { type: '3rdParty', init: jest.fn() },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ groupId: 'g1' }),
}));

const USUARIOS = [['yo', 'Yo'], ['ana', 'Ana'], ['beto', 'Beto']].map(([id, name]) => ({ id, name }) as User);
const grupo: Group = {
  id: 'g1', name: 'Viaje', memberIds: ['yo', 'ana', 'beto'], currency: 'ARS', miembros: {},
  createdAt: 0, createdById: 'yo', updatedAt: 0, isDeleted: false,
};
const gasto = (id: string, paidById: string, monto: number): Expense => ({
  id, groupId: 'g1', description: 'x', currency: 'ARS', paidById, splitMode: 'custom', amount: monto,
  splits: [{ userId: 'yo', amount: monto, isPaid: false }],
  category: 'other', date: 0, createdAt: 0, createdById: paidById, updatedAt: 0, isDeleted: false,
} as Expense);

const VARIOS = 'settle.to_label: settle.people_count:2';
const pagos = () => usePaymentStore.getState().payments;

beforeEach(() => {
  useAuthStore.setState({ currentUser: USUARIOS[0] });
  useUserStore.setState({ users: USUARIOS });
  useGroupStore.setState({ groups: [grupo] });
  // «Para:» arranca en Ana, pero a quien más le debo es a Beto.
  useExpenseStore.setState({ expenses: [gasto('e1', 'ana', 30000), gasto('e2', 'beto', 60000)] });
  usePaymentStore.setState({ payments: [] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

describe.each(['aero', 'default'] as const)('tarjeta de Saldar (skin %s)', skin => {
  function abrir() {
    useSettingsStore.setState({ skin });
    const r = render(<SettleNewScreen />);
    return { r, todo: () => fireEvent.press(r.getByTestId('settle-mode-all')) };
  }

  it('de a uno muestra el nombre', () => {
    const { r } = abrir();
    expect(r.getByLabelText('settle.to_label: Ana')).toBeTruthy();
  });

  it('en «todo» dice a cuántas personas va, y la confirmación dice lo mismo', () => {
    const p = abrir();
    p.todo();
    expect(p.r.getByLabelText(VARIOS)).toBeTruthy();
    expect(p.r.getByText('settle.people_count:2')).toBeTruthy();
    expect(p.r.queryByText('Ana')).toBeNull();
    fireEvent.press(p.r.getByTestId('settle-save'));
    expect(pagos()).toHaveLength(2);
    expect(p.r.getByText('settle.done_to_many:2')).toBeTruthy();
  });

  it('si lo escrito alcanza para una sola, muestra a quien lo va a recibir', () => {
    const p = abrir();
    p.todo();
    fireEvent.changeText(p.r.getByDisplayValue(/^900(,00)?$/), '0,01');
    expect(p.r.getByLabelText('settle.to_label: Beto')).toBeTruthy();
    fireEvent.press(p.r.getByTestId('settle-save'));
    expect(pagos().map(x => x.toUserId)).toEqual(['beto']);
  });

  it('sin monto escrito sigue diciendo que es para todas', () => {
    const p = abrir();
    p.todo();
    fireEvent.changeText(p.r.getByDisplayValue(/^900(,00)?$/), '');
    expect(p.r.getByLabelText(VARIOS)).toBeTruthy();
  });

  it('elegir a alguien en «Para:» devuelve su nombre', () => {
    const p = abrir();
    p.todo();
    fireEvent.press(p.r.getByLabelText(VARIOS));
    fireEvent.press(p.r.getAllByText('Beto').at(-1)!);
    expect(p.r.getByLabelText('settle.to_label: Beto')).toBeTruthy();
    expect(p.r.queryByText('settle.people_count:2')).toBeNull();
  });
});

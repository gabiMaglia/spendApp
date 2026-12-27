import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import NewExpenseScreen from '@/app/expense/new';
import NewGroupScreen from '@/app/groups/new';
import SettleNewScreen from '@/app/settle/new';
import { HojaDeTraspaso } from '@/src/screens/groupDetail/components/HojaDeTraspaso';
import { useAltaDeMiembro } from '@/src/screens/groupDetail/hooks/useAltaDeMiembro';
import { useAddContactSheet } from '@/src/screens/friends/hooks/useAddContactSheet';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { motivoDeExceso } from '@/src/services/topeDeRegistro';
import type { Expense, Group, User } from '@/src/types/models';

/** EXP-4: un doble toque en «Guardar»/«Crear» crea UN registro. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  announceGroupToContacts: jest.fn(), schedulePublish: jest.fn(), deviceId: () => 'dev-1',
}));
jest.mock('@/src/services/topeDeRegistro', () => ({ motivoDeExceso: jest.fn(() => null) }));
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

const YO = { id: 'yo', name: 'Yo' } as User;
const ANA = { id: 'ana', name: 'Ana' } as User;
const grupo: Group = {
  id: 'g1', name: 'Viaje', memberIds: ['yo', 'ana'], currency: 'ARS', miembros: {},
  createdAt: 0, createdById: 'yo', updatedAt: 0, isDeleted: false,
};
const deuda = {
  id: 'e0', groupId: 'g1', description: 'x', currency: 'ARS', paidById: 'ana', amount: 60000,
  splitMode: 'custom', splits: [{ userId: 'yo', amount: 60000, isPaid: false }],
  category: 'other', date: 0, createdAt: 0, createdById: 'ana', updatedAt: 0, isDeleted: false,
} as Expense;

const mockExceso = motivoDeExceso as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockExceso.mockReturnValue(null);
  mockParams = { groupId: 'g1' };
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  useAuthStore.setState({ currentUser: YO });
  useUserStore.setState({ users: [YO, ANA] });
  useGroupStore.setState({ groups: [grupo] });
  useExpenseStore.setState({ expenses: [] });
  usePaymentStore.setState({ payments: [] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

const tocarDos = (el: Parameters<typeof fireEvent.press>[0]) => { fireEvent.press(el); fireEvent.press(el); };

function nuevoGasto() {
  const r = render(<NewExpenseScreen />);
  fireEvent.changeText(r.getByPlaceholderText(/^expense\.description/), 'Cena');
  fireEvent.changeText(r.getByPlaceholderText(/^0([.,]00)?$/), '100');
  return r;
}

describe('doble toque', () => {
  it('nuevo gasto de grupo', () => {
    tocarDos(nuevoGasto().getByTestId('expense-save-btn'));
    expect(useExpenseStore.getState().expenses).toHaveLength(1);
  });

  it('gasto rechazado por el tope: el botón vuelve a andar', () => {
    const r = nuevoGasto();
    mockExceso.mockReturnValueOnce('sync.x');
    tocarDos(r.getByTestId('expense-save-btn'));
    expect(useExpenseStore.getState().expenses).toHaveLength(1);
  });

  it('nuevo grupo, también tras un rechazo', () => {
    const r = render(<NewGroupScreen />);
    fireEvent.changeText(r.getByPlaceholderText('groups.name_placeholder'), 'Asado');
    mockExceso.mockReturnValueOnce('sync.x');
    fireEvent.press(r.getByTestId('group-new-save'));
    expect(useGroupStore.getState().groups).toHaveLength(1);
    tocarDos(r.getByTestId('group-new-save'));
    expect(useGroupStore.getState().groups).toHaveLength(2);
  });

  it('saldar en grupo', () => {
    useExpenseStore.setState({ expenses: [deuda] });
    tocarDos(render(<SettleNewScreen />).getByTestId('settle-save'));
    expect(usePaymentStore.getState().payments).toHaveLength(1);
  });

  it('saldar desde Amigos: dos diálogos aceptados escriben una vez', () => {
    useExpenseStore.setState({ expenses: [deuda] });
    mockParams = { toId: 'ana' };
    const r = render(<SettleNewScreen />);
    tocarDos(r.getByTestId('settle-save'));
    const dialogos = (Alert.alert as jest.Mock).mock.calls;
    expect(dialogos).toHaveLength(2);
    act(() => { for (const d of dialogos) d[2][1].onPress(); });
    expect(usePaymentStore.getState().payments).toHaveLength(1);
  });

  it('traspaso a grupo nuevo', () => {
    const r = render(
      <HojaDeTraspaso visible onClose={jest.fn()} group={grupo} currentUser={YO} cantidadGastos={1} />,
    );
    tocarDos(r.getByTestId('traspaso-confirmar-btn'));
    expect(useGroupStore.getState().groups).toHaveLength(2);
  });

  it('persona sin app en el grupo', () => {
    const { result } = renderHook(() => useAltaDeMiembro(grupo, jest.fn(), true));
    act(() => { result.current.handleAddMemberSinApp('Caro'); result.current.handleAddMemberSinApp('Caro'); });
    expect(useUserStore.getState().users.filter(u => u.name === 'Caro')).toHaveLength(1);
  });

  it('contacto nuevo a mano; al reabrir la hoja se puede cargar otro', () => {
    const { result } = renderHook(() => useAddContactSheet());
    act(() => { result.current.open(); });
    act(() => { result.current.setName('Caro'); });
    act(() => { result.current.confirm(); result.current.confirm(); });
    expect(useUserStore.getState().users).toHaveLength(3);
    act(() => { result.current.open(); });
    act(() => { result.current.setName('Dani'); });
    act(() => { result.current.confirm(); });
    expect(useUserStore.getState().users).toHaveLength(4);
  });
});

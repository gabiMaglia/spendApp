import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import SettleNewScreen from '@/app/settle/new';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import type { Expense, Group, User } from '@/src/types/models';

/** PLA-10: «Saldar todo» son MIS deudas; con «De:» en otra persona no existe. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ groupId: 'g1' }),
}));

const USUARIOS = [['yo', 'Yo'], ['ana', 'Ana'], ['beto', 'Beto']].map(([id, name]) => ({ id, name }) as User);

const grupo = (id: string, name: string): Group => ({
  id, name, memberIds: ['yo', 'ana', 'beto'], currency: 'ARS', miembros: {},
  createdAt: 0, createdById: 'yo', updatedAt: 0, isDeleted: false,
});

const gasto = (id: string, groupId: string, paidById: string, deudor: string, monto: number): Expense => ({
  id, groupId, description: 'x', currency: 'ARS', paidById, splitMode: 'custom', amount: monto,
  splits: [{ userId: deudor, amount: monto, isPaid: false }],
  category: 'other', date: 0, createdAt: 0, createdById: paidById, updatedAt: 0, isDeleted: false,
} as Expense);

const pagos = () => usePaymentStore.getState().payments;

function abrir() {
  const r = render(<SettleNewScreen />);
  return {
    r,
    todo: () => fireEvent.press(r.getByTestId('settle-mode-all')),
    deAna: () => {
      fireEvent.press(r.getByText('settle.from_label'));
      fireEvent.press(r.getAllByText('Ana').at(-1)!);
    },
    deMi: () => {
      fireEvent.press(r.getByText('settle.from_label'));
      fireEvent.press(r.getAllByText(/^(common\.you|Yo)$/).at(-1)!);
    },
    para: (nombre: string) => {
      fireEvent.press(r.getByText('settle.to_label'));
      fireEvent.press(r.getAllByText(nombre).at(-1)!);
    },
    guardar: () => fireEvent.press(r.getByTestId('settle-save')),
  };
}

beforeEach(() => {
  useAuthStore.setState({ currentUser: USUARIOS[0] });
  useUserStore.setState({ users: USUARIOS });
  useGroupStore.setState({ groups: [grupo('g1', 'Viaje'), grupo('g2', 'Casa'), grupo('g3', 'Quinta')] });
  useExpenseStore.setState({ expenses: [
    gasto('e1', 'g1', 'ana', 'yo', 60000),
    gasto('e2', 'g1', 'beto', 'yo', 30000),
    gasto('e3', 'g1', 'beto', 'ana', 10000),
    // En «Casa» le debo sólo a Beto, y la pantalla arranca pagándole a Ana.
    gasto('e4', 'g2', 'beto', 'yo', 5000),
    // En «Quinta» les debo a los dos.
    gasto('e5', 'g3', 'ana', 'yo', 7000),
    gasto('e6', 'g3', 'beto', 'yo', 2000),
  ] });
  usePaymentStore.setState({ payments: [] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

describe('Saldar «Todo» con «De:» en otra persona', () => {
  it('no se ofrece', () => {
    const p = abrir();
    expect(p.r.getByTestId('settle-mode-all')).toBeTruthy();
    p.deAna();
    expect(p.r.queryByTestId('settle-mode-all')).toBeNull();
  });

  it('elegido antes de cambiar «De:», no registra pagos a mi nombre', () => {
    const p = abrir();
    p.todo();
    p.deAna();
    p.guardar();
    // Ana no me debe nada: el monto queda en 0 y no se escribe ningún pago.
    expect(pagos()).toEqual([]);
  });

  it('al volver a mí arranca de a uno, sin repartir lo tipeado', () => {
    const p = abrir();
    p.todo();
    p.deAna();
    p.deMi();
    p.guardar();
    expect(pagos()).toHaveLength(1);
    expect(pagos()[0]!.fromUserId).toBe('yo');
  });

  it('al cambiar de grupo se vuelve a «de a uno»: cobra quien muestra «Para:»', () => {
    const p = abrir();
    p.todo();
    fireEvent.press(p.r.getByText('Viaje'));
    fireEvent.press(p.r.getByText('Casa'));
    fireEvent.changeText(p.r.getByDisplayValue(/^(0(,00)?)?$/), '10');
    p.guardar();
    // A Ana no le debo nada en «Casa»: no hay pago, y menos a Beto.
    expect(pagos()).toEqual([]);
  });

  it('cambiar de grupo a otro con dos acreedores arranca «de a uno»', () => {
    const p = abrir();
    p.todo();
    fireEvent.press(p.r.getByText('Viaje'));
    fireEvent.press(p.r.getByText('Quinta'));
    expect(p.r.getByTestId('settle-mode-all')).toBeTruthy();
    p.guardar();
    expect(pagos().map(x => [x.toUserId, x.amount])).toEqual([['ana', 7000]]);
  });

  it('D-1: elegir «Para:» en modo «todo» paga sólo a quien se ve, lo que se ve', () => {
    const p = abrir();
    p.todo();
    p.para('Beto');
    expect(p.r.getByDisplayValue(/^300(,00)?$/)).toBeTruthy();
    p.guardar();
    expect(pagos().map(x => [x.toUserId, x.amount])).toEqual([['beto', 30000]]);
  });

  it('D-1: re-elegir en «Para:» a la misma persona también sale de «todo»', () => {
    const p = abrir();
    p.todo();
    p.para('Ana');
    expect(p.r.getByDisplayValue(/^600(,00)?$/)).toBeTruthy();
    p.guardar();
    expect(pagos().map(x => [x.toUserId, x.amount])).toEqual([['ana', 60000]]);
  });

  it('T-362: re-elegir «De:» desde «todo» deja un monto que se puede registrar', () => {
    const p = abrir();
    p.todo();
    p.deMi();
    p.guardar();
    expect(pagos().map(x => [x.toUserId, x.amount])).toEqual([['ana', 60000]]);
  });

  it('T-362: re-elegir el mismo grupo desde «todo», también', () => {
    const p = abrir();
    p.todo();
    fireEvent.press(p.r.getByText('Viaje'));
    fireEvent.press(p.r.getAllByText('Viaje').at(-1)!);
    p.guardar();
    expect(pagos().map(x => [x.toUserId, x.amount])).toEqual([['ana', 60000]]);
  });
});

describe('T-362: el grupo se cierra con Saldar abierto', () => {
  afterEach(() => { useArchiveStore.setState({ archivedIds: [], reasons: {} }); });

  it.each(['manual', 'limit'] as const)('archivado (%s): no registra el pago', razón => {
    const p = abrir();
    act(() => { useArchiveStore.getState().setArchived('g1', true, razón); });
    p.guardar();
    expect(pagos()).toEqual([]);
    expect(p.r.getByText('groups.archived_readonly_hint')).toBeTruthy();
  });
});

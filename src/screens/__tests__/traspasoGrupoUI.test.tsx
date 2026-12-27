import React from 'react';
import { Alert } from 'react-native';
import { act, render, fireEvent } from '@testing-library/react-native';
import GroupDetailScreen from '@/app/groups/[id]';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { HojaDeTraspaso } from '@/src/screens/groupDetail/components/HojaDeTraspaso';
import type { User, Group, Expense } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ id: 'g1' }),
}));

const ANA = { id: 'ana', name: 'Ana' } as User;

function grupo(): Group {
  return {
    id: 'g1', name: 'Viaje', memberIds: ['ana', 'beto'], currency: 'ARS',
    miembros: {}, // T-182: placeholder de tipo (fixture no ejercita el roster)
    createdAt: 1_000, updatedAt: 1_000, isDeleted: false,
    createdById: 'ana',
  };
}

function gastos(n: number): Expense[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `e${i}`, groupId: 'g1', description: `g${i}`, amount: 1_000, currency: 'ARS',
    paidById: 'ana', splits: [{ userId: 'beto', amount: 1_000, isPaid: false }],
    splitMode: 'equal', category: 'other', date: 1_000, createdAt: 1_000, updatedAt: 1_000,
    createdById: 'ana', isDeleted: false,
  }));
}

beforeEach(() => {
  useAuthStore.setState({ currentUser: ANA });
  useUserStore.setState({ users: [ANA, { id: 'beto', name: 'Beto' } as User] });
  useGroupStore.setState({ groups: [grupo()] });
  usePaymentStore.setState({ payments: [] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

/** Lo que deja un traspaso: la marca en el grupo viejo y el archivado por límite. */
function yaTraspasado() {
  useGroupStore.setState({ groups: useGroupStore.getState().groups.map(
    g => (g.id === 'g1' ? { ...g, supersededByGroupId: 'g2' } : g)) });
  useArchiveStore.getState().setArchived('g1', true, 'limit');
}

describe('aviso y botón de traspaso en el detalle del grupo', () => {
  it('con menos de 350 gastos, no muestra el aviso', () => {
    useExpenseStore.setState({ expenses: gastos(349) });
    const r = render(<GroupDetailScreen />);
    expect(r.queryByTestId('traspaso-banner')).toBeNull();
  });

  it('con 350 gastos o más, muestra el aviso de traspaso', () => {
    useExpenseStore.setState({ expenses: gastos(350) });
    const r = render(<GroupDetailScreen />);
    expect(r.getByTestId('traspaso-banner')).toBeTruthy();
  });

  it('el botón "Traspasar a grupo nuevo" está siempre disponible, aunque haya pocos gastos', () => {
    useExpenseStore.setState({ expenses: gastos(2) });
    const r = render(<GroupDetailScreen />);
    expect(r.getByTestId('traspaso-manual-btn')).toBeTruthy();
  });

  it('tocar el botón manual y confirmar crea el grupo nuevo y archiva el viejo', () => {
    useExpenseStore.setState({ expenses: gastos(2) });
    const r = render(<GroupDetailScreen />);

    fireEvent.press(r.getByTestId('traspaso-manual-btn'));
    fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));

    const grupos = useGroupStore.getState().groups;
    expect(grupos).toHaveLength(2);
    expect(grupos.find(g => g.id === 'g1')?.supersededByGroupId).toBeDefined();
  });

  // U4 (lote UI 2026-09-28): el botón de traspaso no aclaraba qué pasa con
  // los saldos pendientes — el PO pidió una línea debajo, junto al botón.
  it('debajo del botón de traspaso manual aclara que los saldos pendientes se trasladan', () => {
    useExpenseStore.setState({ expenses: gastos(2) });
    const r = render(<GroupDetailScreen />);

    expect(r.getByTestId('traspaso-manual-btn')).toBeTruthy();
    expect(r.getByText('groups.traspaso_carry_over_hint')).toBeTruthy();
  });

  it('sin el botón manual (grupo archivado) tampoco aparece la aclaración', () => {
    useExpenseStore.setState({ expenses: gastos(400) });
    yaTraspasado();

    const r = render(<GroupDetailScreen />);
    expect(r.queryByText('groups.traspaso_carry_over_hint')).toBeNull();
  });

  // Minor de la revisión final: un grupo YA archivado no puede ofrecer un
  // traspaso nuevo — re-traspasarlo pisaría su `supersededByGroupId` y
  // produciría un duplicado.
  it('con el grupo ya archivado, ni el aviso ni el botón manual aparecen', () => {
    useExpenseStore.setState({ expenses: gastos(400) });
    yaTraspasado();

    const r = render(<GroupDetailScreen />);
    expect(r.queryByTestId('traspaso-banner')).toBeNull();
    expect(r.queryByTestId('traspaso-manual-btn')).toBeNull();
  });
});

it('T-362: el traspaso llega con la hoja abierta y confirmar no duplica la deuda', () => {
  const aviso = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  useExpenseStore.setState({ expenses: gastos(2) });
  const r = render(<GroupDetailScreen />);
  fireEvent.press(r.getByTestId('traspaso-manual-btn'));
  act(() => { yaTraspasado(); });
  fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));
  expect(useGroupStore.getState().groups).toHaveLength(1);
  expect(aviso).toHaveBeenCalledWith('groups.archived_readonly_title', 'groups.archived_readonly_hint');
  expect(r.UNSAFE_getByType(HojaDeTraspaso).props.visible).toBe(false);
  aviso.mockRestore();
});

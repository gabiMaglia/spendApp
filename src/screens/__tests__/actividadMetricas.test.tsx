import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import ActivityScreen from '@/app/(tabs)/activity';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useAuthStore } from '@/src/store/authStore';
import type { Group, User } from '@/src/types/models';

/** T-308: Actividad suma el segmento Movimientos / Métricas; arranca en Movimientos. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({}),
}));

const ANA = { id: 'ana', name: 'Ana' } as User;
const grupo = {
  id: 'g1', name: 'Asado', memberIds: ['ana'], currency: 'ARS', miembros: {},
  createdAt: 0, createdById: 'ana', updatedAt: 0, isDeleted: false,
} as Group;

beforeEach(() => {
  useAuthStore.setState({ currentUser: ANA });
  useUserStore.setState({ users: [ANA] });
  useGroupStore.setState({ groups: [grupo] });
  usePaymentStore.setState({ payments: [] });
  useExpenseStore.setState({ expenses: [] });
});

describe('Actividad — segmento Métricas (T-308)', () => {
  it('arranca en Movimientos: hay filtros del feed y no hay métricas', () => {
    const r = render(<ActivityScreen />);
    expect(r.getByText('activity.filter_all')).toBeTruthy();
    expect(r.queryByTestId('metricas-vista')).toBeNull();
  });

  it('tocar Métricas oculta el filtro de grupos y muestra la vista; volver a Movimientos la oculta', () => {
    const r = render(<ActivityScreen />);
    fireEvent.press(r.getByText('activity.metrics.tab_metrics'));
    expect(r.getByTestId('metricas-vista')).toBeTruthy();
    expect(r.queryByText('activity.filter_all')).toBeNull();

    fireEvent.press(r.getByText('activity.metrics.tab_feed'));
    expect(r.queryByTestId('metricas-vista')).toBeNull();
    expect(r.getByText('activity.filter_all')).toBeTruthy();
  });
});

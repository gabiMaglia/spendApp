import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { VistaMetricas } from '@/src/screens/activity/metricas/VistaMetricas';
import { usePersonalStore } from '@/src/store/personalStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { Expense, Group, PersonalEntry } from '@/src/types/models';

const hoy = Date.now();
const entrada = (currency: string, amount = 1_000): PersonalEntry => ({
  id: currency, kind: 'expense', description: currency, amount, currency, category: 'food',
  date: hoy, createdAt: hoy, updatedAt: hoy, isDeleted: false,
} as PersonalEntry);
const presupuesto = { currency: 'ARS' as const, monthlyAmount: 0, includeOwedToMe: false };

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: 'u_yo' } as never });
  useGroupStore.setState({ groups: [] });
  useArchiveStore.setState({ archivedIds: [] });
  useExpenseStore.setState({ expenses: [] });
});

describe('VistaMetricas', () => {
  it('sin datos en el mes muestra el estado vacío', () => {
    usePersonalStore.setState({ entries: [], budget: presupuesto });
    const { getByTestId } = render(<VistaMetricas />);
    expect(getByTestId('metricas-vacio')).toBeTruthy();
  });

  it('con datos muestra los bloques; sin grupos no hay «quién pone más»', () => {
    usePersonalStore.setState({ entries: [entrada('ARS')], budget: presupuesto });
    const { queryByTestId, getAllByTestId } = render(<VistaMetricas />);
    expect(queryByTestId('metricas-vacio')).toBeNull();
    expect(getAllByTestId(/^metricas-semana-/)).toHaveLength(4);
    expect(queryByTestId(/^metricas-persona-/)).toBeNull();
  });

  it('en el mes actual la flecha › está deshabilitada; al volver un mes se habilita', () => {
    usePersonalStore.setState({ entries: [entrada('ARS')], budget: presupuesto });
    const { getByTestId } = render(<VistaMetricas />);
    expect(getByTestId('metricas-mes-siguiente').props.accessibilityState?.disabled).toBe(true);
    fireEvent.press(getByTestId('metricas-mes-anterior'));
    expect(getByTestId('metricas-mes-siguiente').props.accessibilityState?.disabled).toBe(false);
  });

  it('las flechas siguen activas en un mes vacío', () => {
    usePersonalStore.setState({ entries: [], budget: presupuesto });
    const { getByTestId } = render(<VistaMetricas />);
    fireEvent.press(getByTestId('metricas-mes-anterior'));
    expect(getByTestId('metricas-vacio')).toBeTruthy();
    expect(getByTestId('metricas-mes-siguiente').props.accessibilityState?.disabled).toBe(false);
  });

  it('con una sola moneda no hay chips; con dos, tocar el chip cambia la moneda', () => {
    usePersonalStore.setState({ entries: [entrada('ARS')], budget: presupuesto });
    const una = render(<VistaMetricas />);
    expect(una.queryByTestId('metricas-monedas')).toBeNull();
    una.unmount();

    usePersonalStore.setState({ entries: [entrada('ARS', 1_000), entrada('EUR', 9_000)], budget: presupuesto });
    const dos = render(<VistaMetricas />);
    expect(dos.getByTestId('metricas-monedas')).toBeTruthy();
    // Arranca en ARS (presupuesto): el monto de EUR (9.000 → «90») no aparece.
    expect(dos.getByTestId('metricas-lo-que-te-toco').props.accessibilityLabel).not.toContain('90');
    fireEvent.press(dos.getByText('EUR'));
    expect(dos.getByTestId('metricas-lo-que-te-toco').props.accessibilityLabel).toContain('90');
  });

  it('con un grupo con gasto en la moneda muestra «quién pone más»', () => {
    const grupo = { id: 'g1', name: 'Asado', memberIds: ['u_yo', 'u_sofi'], miembros: {}, currency: 'ARS',
      createdAt: 0, createdById: 'u_yo', updatedAt: 0, isDeleted: false } as unknown as Group;
    const gasto = { id: 'e1', groupId: 'g1', description: 'Carne', amount: 10_000, currency: 'ARS',
      paidById: 'u_sofi', splitMode: 'equal', category: 'food',
      splits: [{ userId: 'u_yo', amount: 5_000, isPaid: false }, { userId: 'u_sofi', amount: 5_000, isPaid: false }],
      date: hoy, createdAt: hoy, createdById: 'u_sofi', updatedAt: hoy, isDeleted: false } as Expense;
    usePersonalStore.setState({ entries: [], budget: presupuesto });
    useGroupStore.setState({ groups: [grupo] });
    useExpenseStore.setState({ expenses: [gasto] });
    const { getByTestId } = render(<VistaMetricas />);
    expect(getByTestId('metricas-persona-u_sofi')).toBeTruthy();
    expect(getByTestId('metricas-persona-u_yo')).toBeTruthy();
  });
});

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

import { SeccionRespaldo } from '@/src/screens/cuenta/components/SeccionRespaldo';
import { useRespaldo } from '@/src/screens/cuenta/hooks/useRespaldo';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import type { Expense, Payment, PersonalEntry } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const mockCompartir: jest.Mock = jest.fn(() => Promise.resolve());
jest.mock('@/src/services/compartirArchivoTemporal', () => ({
  compartirArchivoTemporal: (...args: unknown[]) => mockCompartir(...args),
}));

function Pantalla() {
  return <SeccionRespaldo respaldo={useRespaldo()} />;
}

const NOW = new Date(2026, 7, 16, 12).getTime();

describe('exportar CSV desde Cuenta → Respaldo (T-323)', () => {
  beforeEach(() => {
    mockCompartir.mockReset().mockResolvedValue(undefined);
    jest.spyOn(Alert, 'alert').mockClear();
    useExpenseStore.setState({ expenses: [] });
    usePersonalStore.setState({ entries: [] });
    usePaymentStore.setState({ payments: [] });
    useGroupStore.setState({ groups: [] });
  });

  it('avisa que el CSV no sirve para restaurar', () => {
    const r = render(<Pantalla />);
    expect(r.getByText('csv.read_only_sub')).toBeTruthy();
    // El personal dice además que los de grupos van en el otro archivo.
    expect(r.getByText('csv.personal_sub')).toBeTruthy();
  });

  it.each([
    ['csv.export_groups', 'csv.empty'],
    ['csv.export_personal', 'csv.empty_personal'],
  ])('sin datos, %s avisa y no comparte', async (fila, aviso) => {
    const r = render(<Pantalla />);
    fireEvent.press(r.getByText(fila));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(aviso));
    expect(mockCompartir).not.toHaveBeenCalled();
  });

  it('comparte los gastos de grupos como CSV', async () => {
    useExpenseStore.setState({ expenses: [{
      id: 'e1', groupId: 'g1', description: 'Cena', amount: 100, currency: 'ARS', paidById: 'ua',
      splits: [], splitMode: 'equal', category: 'food', date: NOW, createdAt: NOW,
      createdById: 'ua', updatedAt: NOW, isDeleted: false,
    } as Expense] });
    const r = render(<Pantalla />);
    fireEvent.press(r.getByText('csv.export_groups'));
    await waitFor(() => expect(mockCompartir).toHaveBeenCalledTimes(1));
    const [nombre, contenido, , tipo] = mockCompartir.mock.calls[0];
    expect(nombre).toMatch(/^hushsplit-grupos-.*\.csv$/);
    expect(contenido).toContain('Cena');
    expect(tipo).toEqual({ mimeType: 'text/csv', UTI: 'public.comma-separated-values-text' });
  });

  it('los pagos entre miembros también salen, y dos toques comparten una vez', async () => {
    let terminar = () => {};
    mockCompartir.mockImplementation(() => new Promise<void>(res => { terminar = res; }));
    useGroupStore.setState({ groups: [{ id: 'g1', name: 'Viaje', memberIds: ['ua', 'ub'] }] } as never);
    usePaymentStore.setState({ payments: [{
      id: 'y1', groupId: 'g1', fromUserId: 'ub', toUserId: 'ua', amount: 2550, currency: 'ARS',
      date: NOW, createdAt: NOW, createdById: 'ub', updatedAt: NOW, isDeleted: false,
    } as Payment] });
    const r = render(<Pantalla />);
    fireEvent.press(r.getByText('csv.export_groups'));
    fireEvent.press(r.getByText('csv.export_groups'));
    await waitFor(() => expect(mockCompartir).toHaveBeenCalledTimes(1));
    expect(mockCompartir.mock.calls[0][1]).toContain('csv.type_payment');
    await act(async () => { terminar(); });
    expect(mockCompartir).toHaveBeenCalledTimes(1);
  });

  it('comparte los movimientos personales guardados', async () => {
    usePersonalStore.setState({ entries: [{
      id: 'p1', kind: 'expense', description: 'Café', amount: 500, currency: 'ARS',
      category: 'food', date: NOW, createdAt: NOW, updatedAt: NOW, isDeleted: false,
    } as PersonalEntry] });
    const r = render(<Pantalla />);
    fireEvent.press(r.getByText('csv.export_personal'));
    await waitFor(() => expect(mockCompartir).toHaveBeenCalledTimes(1));
    expect(mockCompartir.mock.calls[0][1]).toContain('Café');
  });

  it('si compartir falla, se ve el error', async () => {
    mockCompartir.mockRejectedValue(new Error('x'));
    usePersonalStore.setState({ entries: [{
      id: 'p1', kind: 'income', description: 'Sueldo', amount: 500, currency: 'ARS',
      category: 'salary', date: NOW, createdAt: NOW, updatedAt: NOW, isDeleted: false,
    } as PersonalEntry] });
    const r = render(<Pantalla />);
    fireEvent.press(r.getByText('csv.export_personal'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('csv.error'));
  });
});

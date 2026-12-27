import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

import RecurrentesScreen from '../RecurrentesScreen';
import { DejarDeRepetir } from '../components/DejarDeRepetir';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { Group, RecurringExpense, User } from '@/src/types/models';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ schedulePublish: jest.fn() }));

const tpl = (over: Partial<RecurringExpense> = {}) => ({
  id: 'r1', groupId: 'g1', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'ua', splitMode: 'equal', memberIds: ['ua', 'ub'], category: 'other',
  rule: { frequency: 'monthly', startDate: Date.UTC(2026, 0, 10) },
  lastMaterializedAt: null, isActive: true,
  createdAt: 0, createdById: 'ua', updatedAt: 1, isDeleted: false,
  ...over,
}) as RecurringExpense;

const grupo = (over: Partial<Group> = {}) =>
  ({ id: 'g1', name: 'Depto', memberIds: ['ua', 'ub'], isDeleted: false, ...over }) as unknown as Group;

const poner = (recurring: RecurringExpense[], g = grupo(), yo = 'ua') => {
  useAuthStore.setState({ currentUser: { id: yo } as User });
  useGroupStore.setState({ groups: [g] });
  useRecurringStore.setState({ recurring });
};

const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
const confirmar = () => {
  const botones = alerta.mock.calls.at(-1)![2]!;
  act(() => botones.find(b => b.style === 'destructive')!.onPress!());
};
beforeEach(() => alerta.mockClear());

describe('pantalla Recurrentes', () => {
  it('estado vacío', () => {
    poner([]);
    expect(render(<RecurrentesScreen />).getByText('recurrentes.empty_title')).toBeTruthy();
  });

  it('lista personales y de mis grupos; ni las canceladas ni las de un grupo borrado', () => {
    poner([
      tpl({ id: 'p', groupId: '', description: 'Netflix' }),
      tpl(),
      tpl({ id: 'x', description: 'Cancelada', isDeleted: true }),
      tpl({ id: 'y', groupId: 'g2', description: 'De grupo ajeno' }),
    ]);
    const s = render(<RecurrentesScreen />);
    expect(s.getByText('Netflix')).toBeTruthy();
    expect(s.getByText('Alquiler')).toBeTruthy();
    expect(s.queryByText('Cancelada')).toBeNull();
    expect(s.queryByText('De grupo ajeno')).toBeNull();

    poner([tpl()], grupo({ isDeleted: true }));
    expect(render(<RecurrentesScreen />).queryByText('Alquiler')).toBeNull();
  });

  it('cada botón dice de qué plantilla es (lector de pantalla)', () => {
    poner([tpl()]);
    const s = render(<RecurrentesScreen />);
    expect(s.getByLabelText('recurrentes.pause Alquiler')).toBeTruthy();
    expect(s.getByLabelText('recurrentes.cancel Alquiler')).toBeTruthy();
  });

  it('una plantilla sin regla (dato roto) no rompe la pantalla', () => {
    poner([tpl({ rule: null as never }), tpl({ id: 'r2', description: 'Luz' })]);
    const s = render(<RecurrentesScreen />);
    expect(s.getByText('Luz')).toBeTruthy();
    expect(s.queryByText('Alquiler')).toBeNull();
  });

  it('el creador pausa y reanuda', () => {
    poner([tpl()]);
    const s = render(<RecurrentesScreen />);
    fireEvent.press(s.getByText('recurrentes.pause'));
    expect(useRecurringStore.getState().recurring[0]!.isActive).toBe(false);
    fireEvent.press(s.getByText('recurrentes.resume'));
    expect(useRecurringStore.getState().recurring[0]!.isActive).toBe(true);
  });

  it('en un grupo ya traspasado no se pausa, sólo se cancela', () => {
    poner([tpl()], grupo({ supersededByGroupId: 'g-nuevo' }));
    const s = render(<RecurrentesScreen />);
    expect(s.queryByText('recurrentes.pause')).toBeNull();
    expect(s.getByText('recurrentes.cancel')).toBeTruthy();
  });

  it('en uno archivado a mano sí: frena la cuota para los demás (T-362)', () => {
    poner([tpl()]);
    useArchiveStore.setState({ archivedIds: ['g1'] });
    expect(render(<RecurrentesScreen />).getByText('recurrentes.pause')).toBeTruthy();
    useArchiveStore.setState({ archivedIds: [] });
  });

  it('a quien no la creó: ve «Pausado», sin botón de reanudar, y cancela para todo el grupo', () => {
    poner([tpl({ isActive: false })], grupo(), 'ub');
    const s = render(<RecurrentesScreen />);
    expect(s.getByText(/recurrentes\.paused/)).toBeTruthy();
    expect(s.queryByText('recurrentes.resume')).toBeNull();
    expect(s.queryByText('recurrentes.pause')).toBeNull();

    fireEvent.press(s.getByText('recurrentes.cancel'));
    // Pausada no carga nada al frenarla: el texto no anuncia vencidas (T-401).
    expect(alerta.mock.calls[0]![1]).toBe('recurrentes.cancel_body_group_al_dia');
    expect(useRecurringStore.getState().recurring[0]!.isDeleted).toBe(false);
    confirmar();
    expect(useRecurringStore.getState().recurring[0]!.isDeleted).toBe(true);
  });
});

describe('«Dejar de repetir» en una cuota', () => {
  it('cancela la plantilla de la cuota, con confirmación', () => {
    poner([tpl({ id: 'p', groupId: '' })]);
    const s = render(<DejarDeRepetir recordId="rec_p_123" />);
    fireEvent.press(s.getByText('recurrentes.stop'));
    expect(alerta.mock.calls[0]![1]).toBe('recurrentes.cancel_body_personal');
    confirmar();
    expect(useRecurringStore.getState().recurring[0]!.isDeleted).toBe(true);
    expect(s.queryByText('recurrentes.stop')).toBeNull();
  });

  it('el primer gasto, cargado a mano, también la ofrece', () => {
    poner([tpl({ id: 'de_abc-123' })]);
    expect(render(<DejarDeRepetir recordId="abc-123" />).getByText('recurrentes.stop')).toBeTruthy();
    expect(render(<DejarDeRepetir recordId="rec_de_abc-123_99" />).getByText('recurrentes.stop')).toBeTruthy();
  });

  it('no aparece en un gasto cargado a mano ni si la plantilla no está', () => {
    poner([tpl()]);
    expect(render(<DejarDeRepetir recordId="abc-123" />).queryByText('recurrentes.stop')).toBeNull();
    expect(render(<DejarDeRepetir recordId="rec_otra_1" />).queryByText('recurrentes.stop')).toBeNull();
  });
});

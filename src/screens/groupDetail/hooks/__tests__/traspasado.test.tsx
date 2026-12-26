/** T-311: lo que se ve y lo que no se puede hacer alrededor de un traspaso. */
import React from 'react';
import { Alert } from 'react-native';
import { render, renderHook } from '@testing-library/react-native';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/services/salirDelGrupo', () => ({ salirDelGrupo: jest.fn() }));

import { SaldoPendienteDeGrupo } from '@/src/screens/groupDetail/components/SaldoPendienteDeGrupo';
import { useAccionesDeGrupo } from '@/src/screens/groupDetail/hooks/useAccionesDeGrupo';
import { anotarSucesorVisto, useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { grupo, gasto, aMedias } from '@/src/test-utils/dosTelefonos';
import type { User } from '@/src/types/models';

const viejo = grupo({ supersededByGroupId: 'g-nuevo' });
const nuevo = grupo({ id: 'g-nuevo', name: 'Viaje (2)' });
const groups = [viejo, nuevo];
// El viejo debe 500; lo trasladado todavía no llegó.
const expenses = [gasto()];
const nombre = (id: string) => id.toUpperCase();

it('el grupo nuevo muestra el saldo pendiente del anterior', () => {
  const { getByText } = render(
    <SaldoPendienteDeGrupo group={nuevo} groups={groups} expenses={expenses} payments={[]} getUserName={nombre} />,
  );
  expect(getByText(/group_detail\.pending_balance_title/)).toBeTruthy();
  expect(getByText(/group_detail\.debt_between/)).toBeTruthy();
});

it('sin saldo pendiente no muestra nada', () => {
  const { toJSON } = render(
    <SaldoPendienteDeGrupo
      group={nuevo} groups={[grupo(), nuevo]} expenses={[aMedias('x', 'g-nuevo', 200, 'a')]}
      payments={[]} getUserName={nombre}
    />,
  );
  expect(toJSON()).toBeNull();
});

it('del grupo traspasado no se sale: se avisa desde dónde', () => {
  useAuthStore.setState({ currentUser: { id: 'a' } as User });
  useGroupStore.setState({ groups });
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { result } = renderHook(() => useAccionesDeGrupo({
    group: viejo, currentUser: { id: 'a' } as User, allExpenses: expenses, allPayments: [], getUserName: nombre,
  }));
  result.current.handleLeave();

  expect(alerta).toHaveBeenCalledWith(
    'group_detail.leave_superseded_title', expect.stringContaining('leave_superseded_body'), expect.anything(),
  );
  expect(salirDelGrupo).not.toHaveBeenCalled();
});

it('si ya salí del grupo nuevo, del viejo se puede salir', () => {
  useAuthStore.setState({ currentUser: { id: 'a' } as User });
  useGroupStore.setState({ groups: [viejo] });
  useArchiveStore.getState().setArchived(viejo.id, true, 'limit');
  anotarSucesorVisto(viejo.id, nuevo.id);
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  alerta.mockClear();
  const { result } = renderHook(() => useAccionesDeGrupo({
    group: viejo, currentUser: { id: 'a' } as User, allExpenses: expenses, allPayments: [], getUserName: nombre,
  }));
  result.current.handleLeave();

  expect(alerta.mock.calls[0]![0]).toBe('group_detail.leave_title');
});

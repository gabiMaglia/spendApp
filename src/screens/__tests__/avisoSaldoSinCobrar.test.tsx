/** T-388: editar, borrar y restaurar avisan antes de dejar plata sin saldar. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import NewExpenseScreen from '@/app/expense/new';
import { useAccionesDeGasto } from '@/src/screens/expenseDetail/hooks/useAccionesDeGasto';
import { useRestaurarConAviso } from '@/src/screens/activity/hooks/useRestoreExpense';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { gasto, grupo, pago } from '@/src/test-utils/dosTelefonos';
import type { User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ expenseId: 'e1' }),
}));

const A = { id: 'a', name: 'Ana' } as User;
const alerta = jest.spyOn(Alert, 'alert');
type Boton = { text: string; onPress?: () => void };
/** Toca el último botón del último aviso abierto. */
const confirmar = () => act(async () => { (alerta.mock.calls.at(-1)![2] as Boton[]).at(-1)!.onPress!(); });
const titulos = () => alerta.mock.calls.map(c => c[0]);
const guardado = () => useExpenseStore.getState().expenses.find(e => e.id === 'e1')!;
const AVISO = 'expense.uncollectable_title';

beforeEach(() => {
  alerta.mockClear();
  useAuthStore.setState({ currentUser: A });
  useUserStore.setState({ users: [A, { id: 'b', name: 'Beto' } as User] });
  useGroupStore.setState({ groups: [grupo({ memberIds: ['a'] })] }); // B salió
  useExpenseStore.setState({ expenses: [gasto()] });
  // Pagó su parte antes de irse: tocar el gasto es lo que descuadra (T-400).
  usePaymentStore.setState({ payments: [pago('pb', 'g-viejo', 'b', 'a', 50_000)] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
});

function editar() {
  const r = render(<NewExpenseScreen />);
  fireEvent.changeText(r.getByTestId('expense-amount'), '600');
  fireEvent.press(r.getByTestId('expense-save-btn'));
}

it('editar el monto avisa y guarda recién al confirmar', async () => {
  editar();
  expect(titulos()).toEqual([AVISO]);
  expect(guardado().amount).toBe(100_000);
  await confirmar();
  expect(guardado().amount).toBe(60_000);
});

const acciones = () => renderHook(() => useAccionesDeGasto({
  id: 'e1', expense: guardado(), currentUser: A,
  addComment: jest.fn(), removeComment: jest.fn(), removeCommentsForExpense: jest.fn(),
})).result.current;

it('borrar avisa después de la confirmación de siempre', async () => {
  acciones().handleRequestDelete();
  await confirmar();
  expect(titulos().at(-1)).toBe(AVISO);
  expect(guardado().isDeleted).toBe(false);
  await confirmar();
  expect(guardado().isDeleted).toBe(true);
});

it('restaurar desde Actividad avisa antes', async () => {
  useExpenseStore.setState({ expenses: [gasto({ isDeleted: true })] });
  usePaymentStore.setState({ payments: [] }); // Borrado antes de que pagara.
  renderHook(() => useRestaurarConAviso(A)).result.current('e1');
  expect(titulos()).toEqual([AVISO]);
  expect(guardado().isDeleted).toBe(true);
  await confirmar();
  expect(guardado().isDeleted).toBe(false);
});

// El grupo se puede cerrar con el aviso abierto: la foto no lo nota.
it.each([
  ['editar', async () => { editar(); }],
  ['borrar', async () => { acciones().handleRequestDelete(); await confirmar(); }],
])('%s: si el grupo se archiva con el aviso abierto, «Seguir» no escribe', async (_t, abrirAviso) => {
  await abrirAviso();
  expect(titulos().at(-1)).toBe(AVISO);
  const antes = guardado();
  act(() => { useArchiveStore.getState().setArchived('g-viejo', true); });
  await confirmar();
  expect(guardado()).toEqual(antes);
  expect(titulos().at(-1)).toBe('groups.archived_readonly_title');
});

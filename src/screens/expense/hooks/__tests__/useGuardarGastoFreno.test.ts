import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { useGuardarGasto, type FormularioDeGasto } from '../useGuardarGasto';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import type { Expense, Group, User } from '@/src/types/models';

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ schedulePublish: jest.fn(), startRelay: jest.fn(), deviceId: () => 'dev' }));
jest.mock('@/src/utils/haptics', () => ({ hapticExito: jest.fn() }));

const borrado = { id: 'e1', groupId: 'g1', description: 'x', amount: 100, currency: 'ARS', isDeleted: true } as Expense;

function form(over: Partial<FormularioDeGasto>): FormularioDeGasto {
  return {
    currentUser: { id: 'a' } as User, isEditMode: true, expenseId: 'e1', hasGroup: true, groupId: 'g1',
    original: { ...borrado, isDeleted: false }, existingExpense: { ...borrado, isDeleted: false },
    description: 'x', amount: 100, currency: 'ARS', category: 'other', date: new Date(0), note: '',
    isIncome: false, payerId: 'a', multiPayer: false, payers: [], splits: [], splitMode: 'equal',
    paraGuardar: [], repartoIntacto: true, recurrence: null, needsAd: false, canSave: true,
    freno: { percentError: false }, ...over,
  } as unknown as FormularioDeGasto;
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useGroupStore.setState({ groups: [{ id: 'g1', memberIds: ['a'], isDeleted: false } as Group] });
  useExpenseStore.setState({ expenses: [borrado] });
});
afterEach(() => { jest.restoreAllMocks(); });

it.each([
  ['porcentajes', { percentError: true }, 'expense.percent_over_100'],
  ['pagadores', { percentError: false, avisoPagadores: 'payers.missing' }, 'payers.missing'],
])('confirmar «Restaurar y guardar» con %s que ya no cierran: lo dice', (_n, freno, titulo) => {
  const r = renderHook((f: FormularioDeGasto) => useGuardarGasto(f), { initialProps: form({}) });
  act(() => { r.result.current(); });
  const [, , botones] = (Alert.alert as jest.Mock).mock.calls.at(-1)!;
  r.rerender(form({ canSave: false, freno }));
  act(() => { botones[1].onPress(); });
  expect((Alert.alert as jest.Mock).mock.calls.at(-1)![0]).toBe(titulo);
  expect(useExpenseStore.getState().expenses[0]!.isDeleted).toBe(true);
});

it('un alta en un grupo archivado no se escribe, aunque canSave siga en true', () => {
  useExpenseStore.setState({ expenses: [] });
  useArchiveStore.setState({ archivedIds: ['g1'] });
  const r = renderHook(() => useGuardarGasto(form({ isEditMode: false, expenseId: undefined, original: undefined })));
  act(() => { r.result.current(); });
  expect(useExpenseStore.getState().expenses).toEqual([]);
  expect((Alert.alert as jest.Mock).mock.calls.at(-1)![0]).toBe('groups.archived_readonly_title');
});

import { renderHook } from '@testing-library/react-native';

import { useGuardarGasto, type FormularioDeGasto } from '../useGuardarGasto';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { splitsDePlantilla } from '@/src/algorithms/recurringSplits';
import { calcularSplits } from '../../repartoDeGasto';
import type { User } from '@/src/types/models';

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ schedulePublish: jest.fn(), startRelay: jest.fn(), deviceId: () => 'dev' }));
jest.mock('@/src/utils/haptics', () => ({ hapticExito: jest.fn() }));

const yo = { id: 'a' } as User;

function form(over: Partial<FormularioDeGasto>): FormularioDeGasto {
  const splits = calcularSplits({
    amount: 10001, members: ['a', 'b', 'c'], splitMode: 'percentage',
    percentSub: 'custom', samePercent: '', customPercents: ['33.33', '33.33'],
  });
  return {
    currentUser: yo, isEditMode: false, hasGroup: true, groupId: 'g1',
    description: 'Alquiler', amount: 10001, currency: 'ARS', category: 'other',
    date: new Date(Date.UTC(2026, 0, 10)), note: '', isIncome: false, payerId: 'a',
    multiPayer: false, payers: [], splits, splitMode: 'percentage',
    recurrence: 'monthly', needsAd: false, canSave: true, ...over,
  } as FormularioDeGasto;
}

beforeEach(() => {
  useRecurringStore.setState({ recurring: [] });
  useGroupStore.setState({ groups: [{ id: 'g1', memberIds: ['a', 'b', 'c'], isDeleted: false } as never] });
});

describe('plantilla recurrente al guardar un gasto', () => {
  it('en porcentaje guarda los % y reproduce el reparto que vio el usuario', () => {
    const f = form({});
    renderHook(() => useGuardarGasto(f)).result.current();

    const t = useRecurringStore.getState().recurring[0]!;
    expect(t.splitValues).toBeDefined();
    const r = splitsDePlantilla(t);
    expect(r.degradado).toBe(false);
    expect(r.splits.map(s => s.amount)).toEqual(f.splits.map(s => s.amount));
  });

  it('en partes iguales no guarda valores', () => {
    const f = form({
      splitMode: 'equal',
      splits: calcularSplits({ amount: 10001, members: ['a', 'b'], splitMode: 'equal', percentSub: 'same', samePercent: '', customPercents: [] }),
    });
    renderHook(() => useGuardarGasto(f)).result.current();
    expect(useRecurringStore.getState().recurring[0]!.splitValues).toBeUndefined();
  });

  it('la plantilla queda ligada al primer gasto (`de_<id>`), de grupo o personal', () => {
    useExpenseStore.setState({ expenses: [] });
    usePersonalStore.setState({ entries: [] });
    renderHook(() => useGuardarGasto(form({}))).result.current();
    const gasto = useExpenseStore.getState().expenses[0]!;
    expect(useRecurringStore.getState().recurring[0]!.id).toBe(`de_${gasto.id}`);

    useRecurringStore.setState({ recurring: [] });
    renderHook(() => useGuardarGasto(form({ hasGroup: false, groupId: '' }))).result.current();
    const entrada = usePersonalStore.getState().entries[0]!;
    expect(useRecurringStore.getState().recurring[0]!.id).toBe(`de_${entrada.id}`);
  });

  it('el gasto nuevo lleva la marca de reparto y la plantilla la hereda (T-322)', () => {
    useExpenseStore.setState({ expenses: [] });
    renderHook(() => useGuardarGasto(form({}))).result.current();
    expect(useExpenseStore.getState().expenses[0]!.id).toMatch(/^n1_/);
    expect(useRecurringStore.getState().recurring[0]!.id).toMatch(/^de_n1_/);
  });
});

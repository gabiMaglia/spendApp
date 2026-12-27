import { renderHook } from '@testing-library/react-native';

import { useGuardarGasto, type FormularioDeGasto } from '../useGuardarGasto';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { splitsDePlantilla } from '@/src/algorithms/recurringSplits';
import { dueSlots, occurrenceAtUtc } from '@/src/algorithms/recurrence';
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

// T-350: correr también con TZ=America/Argentina/Buenos_Aires, America/Los_Angeles
// y Pacific/Auckland.
describe('hora de la plantilla nueva', () => {
  const guardar = (date: Date) => {
    renderHook(() => useGuardarGasto(form({ date }))).result.current();
    return useRecurringStore.getState().recurring[0]!;
  };
  const dia = (d: Date) => [d.getFullYear(), d.getMonth(), d.getDate()];
  const diaUtc = (d: Date) => [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];

  it.each([
    ['fin de mes de noche', new Date(2026, 0, 30, 22, 0)],
    ['día 31 de madrugada', new Date(2026, 0, 31, 0, 30)],
    ['en invierno', new Date(2026, 6, 31, 23, 30)],
  ])('%s: queda a las 13:00 del mismo día y cada cuota vence el día que muestra', (_n, date) => {
    const t = guardar(date);
    const ancla = new Date(t.rule.startDate);
    expect([dia(ancla), ancla.getHours(), ancla.getMinutes()]).toEqual([dia(date), 13, 0]);
    expect(t.lastMaterializedAt).toBe(t.rule.startDate);
    const cuotas = dueSlots(t.rule, t.lastMaterializedAt, occurrenceAtUtc(t.rule, 24));
    expect(cuotas).toHaveLength(24);
    for (const c of cuotas) {
      expect(diaUtc(new Date(c.legacy))).toEqual(dia(new Date(c.at)));
      expect(Math.abs(c.at - c.legacy)).toBeLessThanOrEqual(3_600_000);
    }
  });

  it('un gasto cargado antes de las 13:00 no se repite ese día', () => {
    const t = guardar(new Date(2026, 0, 10, 8, 0));
    expect(dueSlots(t.rule, t.lastMaterializedAt, new Date(2026, 0, 10, 23, 59).getTime())).toEqual([]);
  });

  it('el gasto cargado a mano conserva su hora', () => {
    useExpenseStore.setState({ expenses: [] });
    const date = new Date(2026, 0, 10, 8, 0);
    guardar(date);
    expect(useExpenseStore.getState().expenses[0]!.date).toBe(date.getTime());
  });
});

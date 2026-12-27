import { renderHook } from '@testing-library/react-native';
import { useBudgetSummary } from '@/src/screens/personal/hooks/useBudgetSummary';
import { usePersonalStore } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import type { FxCache } from '@/src/services/fx';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
let mockCache: FxCache | null = null;
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'),
  readCache: () => mockCache,
  ensureRates: () => Promise.resolve(mockCache),
}));

const fx: FxCache = { base: 'USD', rates: { USD: 1, ARS: 1000 }, fetchedAt: 1, nextUpdateAt: 0 };
const base = { totalIncome: 0, positiveCarryover: 0, totalSpent: 0, owedToMe: 0, youOwe: 0, esMesActual: true,
  pendiente: { gastado: false, aFavor: false, meDeben: false, deudas: false } };

beforeEach(() => {
  mockCache = fx;
  useSettingsStore.setState({ displayCurrency: 'ARS' });
  usePersonalStore.setState({ entries: [], budget: { currency: 'ARS', monthlyAmount: 1000, includeOwedToMe: true } });
});

describe('useBudgetSummary (T-313)', () => {
  it('PLA-7: 1.000 + arrastre 1.000 + me deben 400 = 2.400, no 2.800', () => {
    const { result } = renderHook(() => useBudgetSummary({ ...base, positiveCarryover: 1000, owedToMe: 400 }));
    expect(result.current.effectiveBudget).toBe(2400);
    expect(result.current.owedInBudget).toBe(400);
  });

  it('en un mes que no es el actual lo que me deben no suma', () => {
    const { result } = renderHook(() => useBudgetSummary({ ...base, owedToMe: 400, youOwe: 10, esMesActual: false }));
    expect(result.current.effectiveBudget).toBe(1000);
    expect(result.current.disponibleTrasSaldar).toBeNull();
  });

  it('disponible tras saldar cuenta cada deuda una sola vez', () => {
    const { result } = renderHook(() => useBudgetSummary({ ...base, owedToMe: 400, youOwe: 100 }));
    expect(result.current.disponibleTrasSaldar).toBe(1300);
  });

  it('PLA-3: el presupuesto en otra moneda se convierte para mostrar, sin reescribirse', () => {
    useSettingsStore.setState({ displayCurrency: 'USD' });
    const { result } = renderHook(() => useBudgetSummary({ ...base, totalSpent: 1 }));
    expect(result.current.remaining).toBe(0);
    expect(result.current.budgetUnavailable).toBe(false);
    expect(usePersonalStore.getState().budget).toMatchObject({ currency: 'ARS', monthlyAmount: 1000 });
  });

  it('sin cotización no suma 0 ni mezcla: el presupuesto queda no disponible', () => {
    mockCache = null;
    useSettingsStore.setState({ displayCurrency: 'USD' });
    const { result } = renderHook(() => useBudgetSummary({ ...base, youOwe: 5 }));
    expect(result.current.hasBudget).toBe(true);
    expect(result.current.budgetUnavailable).toBe(true);
    expect(result.current.disponibleTrasSaldar).toBeNull();
  });
});

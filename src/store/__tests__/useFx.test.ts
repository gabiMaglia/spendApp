import { act, renderHook } from '@testing-library/react-native';
import { useFx } from '@/src/store/useFx';
import { ensureRates } from '@/src/services/fx';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';

/** T-351 (D-1): «cargando» vale ya en el primer render que necesita cotizaciones. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'), readCache: () => null, ensureRates: jest.fn(),
}));
const cotizar = ensureRates as jest.Mock;
const gasto = (id: string, currency: string) => ({ id, currency, isDeleted: false }) as never;

beforeEach(() => {
  useSettingsStore.setState({ displayCurrency: 'ARS' });
  useExpenseStore.setState({ expenses: [gasto('a', 'ARS')] });
  usePaymentStore.setState({ payments: [] });
  usePersonalStore.setState({ entries: [], budget: { monthlyAmount: 0, currency: 'ARS' } as never });
  cotizar.mockReset().mockResolvedValue(null);
});

it('al llegar otra moneda no hay ningún render sin cotización y sin «cargando»', async () => {
  cotizar.mockReturnValue(new Promise(() => {}));
  const vistos: boolean[] = [];
  renderHook(() => { const r = useFx(); vistos.push(r.loading); return r; });
  expect(vistos.at(-1)).toBe(false);

  vistos.length = 0;
  act(() => { useExpenseStore.setState({ expenses: [gasto('a', 'ARS'), gasto('b', 'USD')] }); });

  expect(vistos.length).toBeGreaterThan(0);
  expect(vistos).not.toContain(false);
});

it('si el pedido falla deja de estar cargando', async () => {
  useExpenseStore.setState({ expenses: [gasto('b', 'USD')] });
  const { result } = renderHook(() => useFx());
  expect(result.current.loading).toBe(true);
  await act(async () => {});
  expect(result.current).toMatchObject({ fx: null, loading: false });
});

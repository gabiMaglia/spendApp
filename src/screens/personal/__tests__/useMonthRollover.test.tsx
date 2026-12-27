import { renderHook, act } from '@testing-library/react-native';
import { useMonthRollover } from '@/src/screens/personal/hooks/useMonthRollover';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import type { FxCache } from '@/src/services/fx';
import { avisarLectura } from '@/src/sync/motor/lecturaTerminada';
import type { PersonalEntry } from '@/src/types/models';

let mockAppStateCb: ((s: string) => void) | null = null;
jest.mock('react-native/Libraries/AppState/AppState', () => ({
  __esModule: true,
  default: {
  addEventListener: (_: string, cb: (s: string) => void) => { mockAppStateCb = cb; return { remove: jest.fn() }; },
  currentState: 'active',
  },
}));

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

let mockCache: FxCache | null = null;
let mockEnsure: jest.Mock;
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'),
  readCache: () => mockCache,
  ensureRates: (...a: unknown[]) => mockEnsure(...a),
}));

const fx: FxCache = { base: 'USD', rates: { USD: 1, ARS: 1000 }, fetchedAt: 1, nextUpdateAt: 0 };
const ahora = new Date();
const mesPrev = new Date(ahora.getFullYear(), ahora.getMonth() - 1, 15, 12).getTime();
const prevKey = (() => { const d = new Date(mesPrev); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();

const gastoUsd = {
  id: 'u1', kind: 'expense', description: 'x', amount: 100, currency: 'USD', category: 'other',
  date: mesPrev, createdAt: mesPrev, updatedAt: mesPrev, isDeleted: false,
} as PersonalEntry;

const carryovers = () => usePersonalStore.getState().entries.filter(x => x.kind === 'carryover');

beforeEach(() => {
  avisarLectura(true); // T-387: la sesión ya leyó el buzón.
  mockCache = null;
  mockEnsure = jest.fn(() => Promise.resolve(null));
  usePersonalStore.setState({
    entries: [gastoUsd],
    budget: { currency: 'ARS', monthlyAmount: 500_000, includeOwedToMe: false },
    lastSeenMonth: prevKey,
  });
});

describe('useMonthRollover multimoneda (T-256)', () => {
  it('sin cotizaciones pospone: no crea carryover ni avanza lastSeenMonth', async () => {
    renderHook(() => useMonthRollover(prevKey, [gastoUsd]));
    await act(async () => {});
    expect(carryovers()).toHaveLength(0);
    expect(usePersonalStore.getState().lastSeenMonth).toBe(prevKey);
  });

  it('cuando llegan las cotizaciones arrastra una sola vez', async () => {
    mockEnsure = jest.fn(() => Promise.resolve(fx));
    const { rerender } = renderHook(() => useMonthRollover(prevKey, [gastoUsd]));
    await act(async () => {});
    expect(carryovers()).toHaveLength(1);
    // 1,00 USD = 1000,00 ARS = 100.000 centavos; 500.000 - 100.000
    expect(carryovers()[0]).toMatchObject({ amount: 400_000, currency: 'ARS', isPositiveCarryover: true });
    expect(usePersonalStore.getState().lastSeenMonth).toBe(currentMonthKey());
    rerender({});
    await act(async () => {});
    expect(carryovers()).toHaveLength(1);
  });

  it('con cotizaciones ya en cache arrastra sin ir a la red', async () => {
    mockCache = fx;
    renderHook(() => useMonthRollover(prevKey, [gastoUsd]));
    await act(async () => {});
    expect(carryovers()).toHaveLength(1);
    expect(mockEnsure).not.toHaveBeenCalled();
  });

  it('si el pedido falla, reintenta al volver a primer plano y arrastra una sola vez', async () => {
    const { rerender } = renderHook(() => useMonthRollover(prevKey, [gastoUsd]));
    await act(async () => {});
    rerender({}); rerender({});
    await act(async () => {});
    expect(mockEnsure).toHaveBeenCalledTimes(1);
    expect(carryovers()).toHaveLength(0);

    mockEnsure = jest.fn(() => Promise.resolve(fx));
    await act(async () => { mockAppStateCb?.('active'); });
    await act(async () => { avisarLectura(true); });
    await act(async () => {});
    expect(mockEnsure).toHaveBeenCalledTimes(1);
    expect(carryovers()).toHaveLength(1);
  });
});

describe('useMonthRollover con varios meses sin abrir (T-313)', () => {
  const mesKey = (atras: number) => {
    const d = new Date(ahora.getFullYear(), ahora.getMonth() - atras, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const gasto = (atras: number, amount: number) => ({
    ...gastoUsd, id: `g${atras}`, currency: 'ARS', amount,
    date: new Date(ahora.getFullYear(), ahora.getMonth() - atras, 15, 12).getTime(),
  } as PersonalEntry);

  it('deja un arrastre por mes: +900 y −1100', async () => {
    const movimientos = [gasto(2, 100), gasto(1, 3000)];
    usePersonalStore.setState({
      entries: movimientos, lastSeenMonth: mesKey(2),
      budget: { currency: 'ARS', monthlyAmount: 1000, includeOwedToMe: false },
    });
    renderHook(() => useMonthRollover(mesKey(2), movimientos));
    await act(async () => {});
    expect(carryovers().map(c => [c.isPositiveCarryover, c.amount])).toEqual([[true, 900], [false, 1100]]);
    expect(usePersonalStore.getState().lastSeenMonth).toBe(currentMonthKey());
  });
});

describe('useMonthRollover: un arrastre por mes (T-326)', () => {
  it('el id sale del mes, igual en cualquier teléfono', async () => {
    mockCache = fx;
    renderHook(() => useMonthRollover(prevKey, [gastoUsd]));
    await act(async () => {});
    expect(carryovers().map(c => c.id)).toEqual([`carry_${currentMonthKey()}`]);
  });

  it('el que se borró no se vuelve a crear', async () => {
    mockCache = fx;
    const borrado = {
      ...gastoUsd, id: `carry_${currentMonthKey()}`, kind: 'carryover', date: Date.now(), isDeleted: true,
    } as PersonalEntry;
    usePersonalStore.setState({ entries: [gastoUsd, borrado] });
    // Como en la app: los movimientos que recibe el hook no traen borrados.
    renderHook(() => useMonthRollover(prevKey, [gastoUsd]));
    await act(async () => {});
    expect(carryovers()).toEqual([borrado]);
  });
});

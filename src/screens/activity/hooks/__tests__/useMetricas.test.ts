import { renderHook, act } from '@testing-library/react-native';
import { useMetricas } from '@/src/screens/activity/hooks/useMetricas';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { Group, PersonalEntry } from '@/src/types/models';

const YO = 'u_yo';
const hoy = Date.now();
const personal = (id: string, currency: string, amount: number): PersonalEntry => ({
  id, kind: 'expense', description: id, amount, currency, category: 'food',
  date: hoy, createdAt: hoy, updatedAt: hoy, isDeleted: false,
} as PersonalEntry);

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: YO } as never });
  useGroupStore.setState({ groups: [] as Group[] });
  useArchiveStore.setState({ archivedIds: [] });
  useExpenseStore.setState({ expenses: [] });
  usePersonalStore.setState({
    entries: [personal('a', 'EUR', 9_000), personal('b', 'ARS', 1_000)],
    budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false },
  });
});

describe('useMetricas', () => {
  it('arranca en el mes actual y en la moneda del presupuesto', () => {
    const { result } = renderHook(() => useMetricas());
    expect(result.current.mes).toBe(currentMonthKey());
    expect(result.current.esMesActual).toBe(true);
    expect(result.current.monedas).toEqual(['EUR', 'ARS']);
    expect(result.current.moneda).toBe('ARS');
    expect(result.current.metricas?.loQueTeToco).toBe(1_000);
  });

  it('cambiar de moneda recalcula', () => {
    const { result } = renderHook(() => useMetricas());
    act(() => result.current.setMoneda('EUR'));
    expect(result.current.metricas?.loQueTeToco).toBe(9_000);
  });

  it('un mes sin datos: sin moneda y sin métricas', () => {
    const { result } = renderHook(() => useMetricas());
    act(() => result.current.setMes('2001-01'));
    expect(result.current.esMesActual).toBe(false);
    expect(result.current.moneda).toBeNull();
    expect(result.current.metricas).toBeNull();
  });
});

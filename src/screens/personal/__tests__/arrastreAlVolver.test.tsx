/**
 * T-387: el mes no se cierra sin las cuotas vencidas (la app quedó en memoria)
 * ni antes de intentar leer el buzón.
 */
import { renderHook, act } from '@testing-library/react-native';
import { useMonthRollover } from '@/src/screens/personal/hooks/useMonthRollover';
import { useMovimientosPersonales } from '@/src/screens/personal/hooks/useMovimientosPersonales';
import { applyDueRecurring, subscribeSessionRehydrate } from '@/src/store/session';
import { useAuthStore } from '@/src/store/authStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import {
  __resetLecturaTerminada, avisarLectura, TOPE_ESPERA_DE_LECTURA_MS,
} from '@/src/sync/motor/lecturaTerminada';
import type { PersonalEntry, RecurringExpense } from '@/src/types/models';

const mockOyentes = new Set<(s: string) => void>();
jest.mock('react-native/Libraries/AppState/AppState', () => ({
  __esModule: true,
  default: {
    addEventListener: (_: string, cb: (s: string) => void) => {
      mockOyentes.add(cb);
      return { remove: () => mockOyentes.delete(cb) };
    },
    currentState: 'active',
  },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const volver = () => act(async () => { [...mockOyentes].forEach(o => o('active')); });
const leer = (ok = true) => act(async () => { avisarLectura(ok); });
const pasan = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const alas12 = (anio: number, mes: number, dia: number) => new Date(anio, mes - 1, dia, 12).getTime();

const alquiler = (over: Partial<RecurringExpense> = {}): RecurringExpense => ({
  id: 'alq', groupId: '', description: 'Alquiler', amount: 80_000, currency: 'ARS', paidById: 'a',
  splitMode: 'equal', memberIds: ['a'], category: 'other',
  rule: { frequency: 'monthly', startDate: alas12(2026, 10, 25) },
  lastMaterializedAt: alas12(2026, 10, 25), isActive: true, createdAt: 1, createdById: 'a',
  updatedAt: 1, isDeleted: false, ...over,
});
const gastoSuelto = (id: string, amount: number, date: number) => ({
  id, kind: 'expense', description: 'x', amount, currency: 'ARS', category: 'other',
  date, createdAt: date, updatedAt: date, isDeleted: false,
}) as PersonalEntry;

const arrastres = () => usePersonalStore.getState().entries.filter(e => e.kind === 'carryover');
const montar = () => renderHook(() =>
  useMonthRollover(usePersonalStore(s => s.lastSeenMonth), useMovimientosPersonales()));

function preparar(hoy: number, lastSeenMonth: string) {
  jest.setSystemTime(hoy);
  useAuthStore.setState({ currentUser: { id: 'a' } as never });
  usePersonalStore.setState({
    entries: [], lastSeenMonth, budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false },
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockOyentes.clear();
  __resetLecturaTerminada();
  useRecurringStore.setState({ recurring: [] });
});
afterEach(() => jest.useRealTimers());

it('volver al otro mes genera la cuota vencida ANTES de cerrar', async () => {
  preparar(alas12(2026, 11, 20), '2026-11');
  useRecurringStore.setState({ recurring: [alquiler()] });
  applyDueRecurring(Date.now());
  avisarLectura(true);
  const { unmount } = montar();
  expect(arrastres()).toHaveLength(0);

  jest.setSystemTime(alas12(2026, 12, 1));
  usePersonalStore.setState({ lastSeenMonth: '2026-11' });
  await volver();
  await leer();

  expect(arrastres()).toHaveLength(1);
  expect(arrastres()[0]).toMatchObject({ amount: 20_000, isPositiveCarryover: true });
  unmount();
});

it('al abrir, el cierre espera la primera lectura aunque salga mal', async () => {
  preparar(alas12(2027, 1, 2), '2026-12');
  const { unmount } = montar();
  await act(async () => {});
  expect(arrastres()).toHaveLength(0);

  // Lo que baja del buzón antes de que termine la lectura entra en el cierre.
  await act(async () => { usePersonalStore.getState().mergeEntries([gastoSuelto('g', 30_000, alas12(2026, 12, 9))]); });
  await leer(false);

  expect(arrastres()[0]).toMatchObject({ amount: 70_000 });
  unmount();
});

it('sin respuesta del buzón cierra igual al vencer el tope', async () => {
  preparar(alas12(2027, 2, 2), '2027-01');
  const { unmount } = montar();
  await pasan(TOPE_ESPERA_DE_LECTURA_MS - 1);
  expect(arrastres()).toHaveLength(0);
  await pasan(1);
  expect(arrastres()).toHaveLength(1);
  unmount();
});

it('al volver de un mes a otro espera la lectura nueva, no la de antes', async () => {
  preparar(alas12(2027, 3, 20), '2027-03');
  avisarLectura(true);
  const { unmount } = montar();

  jest.setSystemTime(alas12(2027, 4, 1));
  await volver();
  expect(arrastres()).toHaveLength(0);
  await act(async () => { usePersonalStore.getState().mergeEntries([gastoSuelto('g2', 30_000, alas12(2027, 3, 30))]); });
  await leer();

  expect(arrastres()[0]).toMatchObject({ amount: 70_000 });
  unmount();
});

it('volver otro día genera las cuotas sin pasar por Personal; el mismo día no recorre de nuevo', async () => {
  preparar(alas12(2027, 5, 20), '2027-05');
  useRecurringStore.setState({ recurring: [alquiler({
    rule: { frequency: 'monthly', startDate: alas12(2027, 4, 25) }, lastMaterializedAt: alas12(2027, 4, 25),
  })] });
  const soltar = subscribeSessionRehydrate();
  applyDueRecurring(Date.now());
  const cuotas = () => usePersonalStore.getState().entries.filter(e => e.id.startsWith('rec_')).length;

  jest.setSystemTime(alas12(2027, 5, 26));
  await volver();
  // Antes de leer no: ahí puede venir un traspaso o la cuota que ya generó otro.
  expect(cuotas()).toBe(0);
  await leer();
  expect(cuotas()).toBe(1);

  useRecurringStore.setState({ recurring: [...useRecurringStore.getState().recurring, alquiler({
    id: 'otro', rule: { frequency: 'monthly', startDate: alas12(2027, 4, 26) }, lastMaterializedAt: alas12(2027, 4, 26),
  })] });
  await volver();
  await leer();
  expect(cuotas()).toBe(1);
  soltar();
});

it('al cambiar de cuenta con la pantalla montada, espera la lectura de la nueva', async () => {
  preparar(alas12(2027, 6, 2), '2027-06');
  avisarLectura(true);
  const { unmount } = montar();
  __resetLecturaTerminada();

  await act(async () => {
    useAuthStore.setState({ currentUser: { id: 'otra' } as never });
    usePersonalStore.setState({ lastSeenMonth: '2027-05' });
  });
  expect(arrastres()).toHaveLength(0);
  await leer();
  expect(arrastres()).toHaveLength(1);
  unmount();
});

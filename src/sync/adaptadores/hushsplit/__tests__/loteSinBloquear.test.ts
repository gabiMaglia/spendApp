import { ed25519 } from '@noble/curves/ed25519.js';
import { applyDelta, type SyncDelta } from '../applyDelta';
import { crearPreparador, VERIFICACIONES_POR_LOTE } from '../prepararAplicacion';
import { signCore } from '@/src/sync/confianza/recordSign';
import { clearVerdictCache } from '@/src/sync/confianza/verdictCache';
import {
  clearRecordHealth, reloadRecordHealth, recordStats, verifyCost, RECORD_HEALTH_KEY,
} from '@/src/sync/confianza/recordHealth';
import { cederHilo } from '@/src/sync/nucleo/cederHilo';
import { toHex } from '@/src/sync/nucleo/hexBytes';
import { EXPENSE } from '@/src/test-utils/recordFixtures';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';

/** T-320: un drenaje grande verifica por lotes cediendo el hilo, y la medición se escribe una vez. */

jest.mock('@/src/sync/nucleo/cederHilo', () => ({ cederHilo: jest.fn(async () => {}) }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({ schedulePublish: jest.fn(), deviceId: () => 'dev' }));
jest.mock('@/src/sync/contactos/contactChannel', () => ({
  getPeer: (userId: string) => (userId === 'ana' ? { secret: 's', identityPublicKey: mockPub() } : null),
}));
const PRIV = new Uint8Array(32).fill(31);
const mockPub = () => toHex(ed25519.getPublicKey(PRIV));

const gastos = (n: number) => Array.from({ length: n }, (_, i) => {
  const base = { ...EXPENSE, id: `x${i}`, createdById: 'ana', rev: 1, updatedAt: 1 };
  return { ...base, ...signCore('expense', base as never, toHex(PRIV)) };
});
const delta = (expenses: unknown[]): SyncDelta => ({
  version: 1, fromUserId: 'ana', timestamp: 1, groups: [], expenses: expenses as never, payments: [], users: [],
});
const ceder = cederHilo as jest.Mock;

beforeEach(() => {
  ceder.mockClear();
  useAuthStore.setState({ currentUser: { id: 'yo', name: 'yo' } as never });
  useExpenseStore.setState({ expenses: [] });
  clearVerdictCache();
  clearRecordHealth();
});

it('applyDelta escribe record_health_v1 una vez por lote, con todos los contadores', () => {
  const set = jest.spyOn(Object.getPrototypeOf(createSecureStorage('users')), 'set');
  applyDelta(delta(gastos(20)), 'yo');

  const escrituras = set.mock.calls.filter(c => String(c[0]).startsWith(RECORD_HEALTH_KEY));
  expect(escrituras).toHaveLength(1);
  reloadRecordHealth();
  expect(recordStats().valida).toBe(20);
  set.mockRestore();
});

it('preparar verifica cediendo el hilo entre lotes, sin aplicar nada, y applyDelta no vuelve a pagar', async () => {
  const d = delta(gastos(10));
  await crearPreparador(() => true)(d);

  expect(ceder).toHaveBeenCalledTimes(10 / VERIFICACIONES_POR_LOTE);
  expect(useExpenseStore.getState().expenses).toHaveLength(0);
  expect(verifyCost().ops).toBe(10);

  applyDelta(d, 'yo');
  expect(verifyCost().ops).toBe(10);
  expect(recordStats().valida).toBe(10);
});

it('el lote se acumula entre rebanadas chicas', async () => {
  const preparar = crearPreparador(() => true);
  for (const g of gastos(4)) await preparar(delta([g]));
  expect(ceder).toHaveBeenCalledTimes(4 / VERIFICACIONES_POR_LOTE);
});

it('si la sesión cambia mientras cedía, deja de verificar', async () => {
  let vigente = true;
  ceder.mockImplementationOnce(async () => { vigente = false; });
  await crearPreparador(() => vigente)(delta(gastos(10)));
  expect(verifyCost().ops).toBe(VERIFICACIONES_POR_LOTE);
});

/**
 * T-396: un recurrente creado en el grupo viejo que quien traspasó no leyó.
 * Sólo se avisa cuántos quedaron: nada copia ni firma una plantilla ajena.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { idHeredado } from '@/src/algorithms/cuotasHeredadas';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { rezagadosDe } from '@/src/services/recurrentesDelTraspaso';
import { applyDueRecurring } from '@/src/store/session';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { foto, sincronizar, telefono, usar, type Telefono } from '@/src/test-utils/dosTelefonos';
import type { RecurringExpense } from '@/src/types/models';

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);
const reloj = (at: number) => jest.setSystemTime(at);

/** B crea el recurrente (semanal no: mensual, vence el 10) y A no llega a leerlo. */
const gym = (over: Partial<RecurringExpense> = {}) => ({
  id: 'r-b', groupId: 'g-viejo', description: 'Gimnasio', amount: 1000, currency: 'ARS', paidById: 'b',
  splitMode: 'equal', memberIds: ['a', 'b'], category: 'other',
  rule: { frequency: 'monthly', startDate: d(1, 10) }, lastMaterializedAt: d(1, 10), isActive: true,
  createdAt: d(1, 10), createdById: 'b', updatedAt: d(1, 10), isDeleted: false, ...over,
}) as RecurringExpense;

function hacer(t: Telefono, fn: () => void): Telefono {
  usar(t);
  fn();
  return foto();
}
const abrir = (t: Telefono) => hacer(t, () => applyDueRecurring(Date.now()));
const cuotas = (t: Telefono) => t.expenses.filter(e => e.id.startsWith('rec_') && !e.isDeleted);
const rezagados = (t: Telefono, id: string) => {
  usar(t);
  return rezagadosDe(t.groups.find(g => g.id === id)!, t.groups, t.recurring, t.user!.id);
};

/** A traspasa sin haber leído la plantilla de B; después B abre y todo se sincroniza. */
function tardia(cuandoAbreB: number, over: Partial<RecurringExpense> = {}) {
  let nuevo = '';
  const a0 = hacer(telefono('a'), () => {
    nuevo = traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', 'a').id;
  });
  reloj(cuandoAbreB);
  let b = abrir({ ...telefono('b'), recurring: [gym(over)] });
  const [b2, a] = sincronizar(b, a0);
  return { a, b: b2, nuevo };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  reloj(d(1, 20));
  useGroupKeyStore.setState({ keys: [] });
  flushScopedWrites();
  createSecureStorage('groups').clearAll();
  createSecureStorage('recurring').clearAll();
});
afterEach(() => jest.useRealTimers());

it('lo que se genera al abrir se publica: no quedan saldos distintos entre los dos', () => {
  const b = hacer({ ...telefono('b'), recurring: [gym()] }, () => { reloj(d(2, 15)); applyDueRecurring(Date.now()); });
  expect(cuotas(b)).toHaveLength(1);
  expect(schedulePublish).toHaveBeenCalledWith('g-viejo', undefined, { silenciosa: true });
});

it('quien traspasó ve que quedó uno en el grupo viejo; los demás no', () => {
  const { a, b, nuevo } = tardia(d(1, 21));
  expect(rezagados(a, nuevo)).toEqual(['r-b']);
  expect(rezagados(b, nuevo)).toEqual([]);
});

it.each([
  ['dado de baja', { isDeleted: true }],
  ['roto, que Recurrentes no muestra', { rule: undefined }],
])('no cuenta uno %s', (_t, over) => {
  const { a, nuevo } = tardia(d(1, 21));
  usar(a);
  expect(rezagadosDe(useGroupStore.getState().getById(nuevo)!, a.groups,
    [gym(over as Partial<RecurringExpense>)], 'a')).toEqual([]);
});

it('no cuenta uno que ya tiene heredera en el grupo nuevo', () => {
  const { a, nuevo } = tardia(d(1, 21));
  usar(a);
  const heredera = gym({ id: idHeredado('r-b', 'x'), groupId: nuevo });
  expect(rezagadosDe(useGroupStore.getState().getById(nuevo)!, a.groups, [gym(), heredera], 'a')).toEqual([]);
});

it('con el grupo viejo fuera de mi vista no cuenta: «Ver» no lo mostraría', () => {
  const { a, nuevo } = tardia(d(1, 21));
  usar(a);
  const grupos = a.groups.map(g => (g.id === 'g-viejo' ? { ...g, memberIds: ['b'] } : g));
  expect(rezagadosDe(a.groups.find(g => g.id === nuevo)!, grupos, a.recurring, 'a')).toEqual([]);
});

it('una marca de traspaso que este teléfono no hizo no avisa', () => {
  const { a, nuevo } = tardia(d(1, 21));
  usar(a);
  const grupos = [...a.groups, {
    ...a.groups.find(g => g.id === 'g-viejo')!, id: 'g-ajeno', supersededByGroupId: nuevo,
  }];
  expect(rezagadosDe(a.groups.find(g => g.id === nuevo)!, grupos, [gym({ groupId: 'g-ajeno' })], 'a')).toEqual([]);
});

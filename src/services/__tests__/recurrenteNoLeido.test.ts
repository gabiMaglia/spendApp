/**
 * T-396: un recurrente creado en el grupo viejo que quien traspasó no leyó.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { pasarRecurrente, recurrentesRezagados } from '@/src/services/recurrentesRezagados';
import { applyDueRecurring } from '@/src/store/session';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { enviar, foto, sincronizar, telefono, usar, type Telefono } from '@/src/test-utils/dosTelefonos';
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
const debe = (t: Telefono, grupoId: string) => {
  const libro = libroDeDeudas(t.groups.find(g => g.id === grupoId), t);
  return deudasDelGrupo(libro.expenses, libro.payments, ['a', 'b'])
    .reduce((n, x) => n + (x.deudor === 'a' ? x.monto : -x.monto), 0);
};
const rezagados = (t: Telefono, id: string) => {
  usar(t);
  return recurrentesRezagados(t.groups.find(g => g.id === id)!);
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

it('a quien traspasó se le ofrece el que quedó en el grupo viejo; a los demás no', () => {
  const { a, b, nuevo } = tardia(d(1, 21));
  expect(rezagados(a, nuevo).map(r => [r.description, r.amount, r.createdById])).toEqual([['Gimnasio', 1000, 'b']]);
  expect(rezagados(b, nuevo)).toEqual([]);
});

it('pasarlo da de baja el viejo, crea uno mío en el nuevo y deja de ofrecerse', () => {
  let { a, b, nuevo } = tardia(d(1, 21));
  a = hacer(a, () => expect(pasarRecurrente('r-b', nuevo)).toBe(true));
  expect(rezagados(a, nuevo)).toEqual([]);
  const vivas = a.recurring.filter(r => !r.isDeleted);
  expect(vivas).toHaveLength(1);
  expect(vivas[0]).toMatchObject({ groupId: nuevo, createdById: 'a', paidById: 'b', amount: 1000 });
  expect(schedulePublish).toHaveBeenCalledWith('g-viejo');
  [a, b] = sincronizar(a, b);
  expect(b.recurring.filter(r => !r.isDeleted).map(r => r.groupId)).toEqual([nuevo]);
});

it('doble toque: una sola plantilla nueva', () => {
  let { a, nuevo } = tardia(d(1, 21));
  a = hacer(a, () => {
    expect(pasarRecurrente('r-b', nuevo)).toBe(true);
    expect(pasarRecurrente('r-b', nuevo)).toBe(false);
  });
  expect(a.recurring.filter(r => !r.isDeleted)).toHaveLength(1);
});

it.each([
  ['pasarlo enseguida', d(1, 21)],
  ['B abrió después del vencimiento, sin saber del traspaso', d(2, 15)],
])('cuota posterior al traspaso (%s): una por mes, en el grupo nuevo, y los dos ven lo mismo', (_t, abreB) => {
  let { a, b, nuevo } = tardia(abreB);
  a = hacer(a, () => { pasarRecurrente('r-b', nuevo); });
  reloj(d(3, 15));
  [a, b] = sincronizar(abrir(a), b);
  [a, b] = sincronizar(a, abrir(b));
  expect([debe(a, nuevo), debe(b, nuevo)]).toEqual([debe(a, nuevo), debe(a, nuevo)]);
  // Saldo inicial del grupo: B debe 500 a A. Dos cuotas (feb y mar) que paga B.
  expect(debe(a, nuevo)).toBe(-50000 + 2 * 500);
});

it('cuota anterior al traspaso que nadie había generado: queda en el viejo, con el mismo id para todos', () => {
  reloj(d(2, 15));
  let nuevo = '';
  let a = hacer(telefono('a'), () => {
    nuevo = traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', 'a').id;
  });
  a = enviar({ ...telefono('b'), recurring: [gym()] }, a);
  a = hacer(a, () => { pasarRecurrente('r-b', nuevo); });
  expect(cuotas(a).map(e => [e.id, e.groupId])).toEqual([[`rec_r-b_${d(2, 10)}`, 'g-viejo']]);
  expect(debe(a, nuevo)).toBe(-50000 + 500);
});

it.each([
  ['en otra moneda', { currency: 'USD' as const }],
  ['creado por alguien que no está en el grupo nuevo', { createdById: 'z' }],
  ['dado de baja', { isDeleted: true }],
])('no ofrece uno %s', (_t, over) => {
  const { a, nuevo } = tardia(d(1, 21), over);
  expect(rezagados(a, nuevo)).toEqual([]);
});

it('una marca de traspaso que este teléfono no hizo no ofrece nada', () => {
  const { a, nuevo } = tardia(d(1, 21));
  usar(a);
  useGroupStore.setState({ groups: [...a.groups, {
    ...a.groups.find(g => g.id === 'g-viejo')!, id: 'g-ajeno', supersededByGroupId: nuevo,
  }] });
  useRecurringStore.setState({ recurring: [gym({ groupId: 'g-ajeno' })] });
  useExpenseStore.setState({ expenses: [] });
  expect(recurrentesRezagados(useGroupStore.getState().getById(nuevo)!)).toEqual([]);
});

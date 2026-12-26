/**
 * T-345: una cuota que otro creó en el grupo viejo antes de enterarse del
 * traspaso no puede sumar además de la del grupo nuevo.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { applyDueRecurring } from '@/src/store/session';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { metricasDelMes } from '@/src/algorithms/metricasDelMes';
import { gruposConGasto } from '@/src/algorithms/quienPone';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import * as reloj109 from '@/src/utils/syncedClock';
import { armarComoDelta } from '@/src/test-utils/armarComoDelta';
import { grupo, gasto, telefono, usar, foto, casilleros, type Telefono } from '@/src/test-utils/dosTelefonos';
import { acotarDeltaAlGrupo } from '@/src/sync/adaptadores/hushsplit/acotarDeltaAlGrupo';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import type { RecurringExpense } from '@/src/types/models';

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);
const reloj = (at: number) => jest.setSystemTime(at);

const tpl = (over: Partial<RecurringExpense> = {}) => ({
  id: 'de_n1_abc', groupId: 'g-viejo', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'a', splitMode: 'equal', memberIds: ['a', 'b'],
  category: 'other', rule: { frequency: 'monthly', startDate: d(1, 10) },
  lastMaterializedAt: d(1, 10), isActive: true, createdAt: d(1, 10), createdById: 'a',
  updatedAt: d(1, 10), isDeleted: false, ...over,
}) as RecurringExpense;

/** B le debe 50000 a A y tienen un alquiler mensual del que B pone 15000. */
const con = (id: string): Telefono => ({ ...telefono(id), recurring: [tpl()] });

function hacer(t: Telefono, fn: () => void): Telefono {
  usar(t);
  fn();
  return foto();
}

/** Como el relay: sólo los grupos pedidos, con el filtro de recepción. */
function enviar(de: Telefono, a: Telefono, ids = de.groups.map(g => g.id)): Telefono {
  usar(de);
  const deltas = ids.map(id => [id, armarComoDelta(id, de.user!.id)] as const);
  usar(a);
  deltas.forEach(([id, delta]) => applyDelta(acotarDeltaAlGrupo(delta, id), a.user!.id));
  return foto();
}

const abrir = (t: Telefono) => hacer(t, () => applyDueRecurring(Date.now()));

function traspasar(t: Telefono) {
  let nuevo = '';
  const despues = hacer(t, () => {
    nuevo = traspasarGrupo(useGroupStore.getState().getById('g-viejo')!, 'Saldo', t.user!.id).id;
  });
  return { t: despues, nuevo };
}

/** A traspasa el 20; el 15 del mes siguiente B abre sin haberse enterado. */
function escenario() {
  const { t, nuevo } = traspasar(con('a'));
  reloj(d(2, 15));
  const b = abrir(con('b'));
  const a = abrir(t);
  return { a, b: abrir(enviar(a, b)), nuevo };
}

const saldos = (a: Telefono, b: Telefono) => [casilleros(a).leDeben, casilleros(b).debe];

beforeEach(() => {
  jest.useFakeTimers();
  reloj(d(1, 20));
  useGroupKeyStore.setState({ keys: [] });
  flushScopedWrites();
  createSecureStorage('groups').clearAll();
  createSecureStorage('recurring').clearAll();
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it('sonda: la cuota de B no sale de su teléfono y aun así los dos ven lo mismo', () => {
  const { a, b } = escenario();
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

it('si el grupo viejo de B llega a publicarse, tampoco suma dos veces, y borrar la nueva converge', () => {
  let { a, b, nuevo } = escenario();
  a = enviar(b, a, ['g-viejo']);
  expect(saldos(a, b)).toEqual([65000, 65000]);
  a = hacer(a, () => {
    const cuota = useExpenseStore.getState().expenses.find(e => e.groupId === nuevo && e.id.startsWith('rec_'))!;
    useExpenseStore.getState().updateExpense(cuota.id, { isDeleted: true });
  });
  b = enviar(a, b, [nuevo]);
  expect(saldos(a, b)).toEqual([50000, 50000]);
});

it('Métricas y «quién puso» cuentan la cuota una vez', () => {
  const { b, nuevo } = escenario();
  usar(b);
  const f = {
    expenses: b.expenses, groups: b.groups, archivedIds: b.archivedIds, personalEntries: [], me: 'b',
  };
  expect(metricasDelMes(f, '2026-02', 'ARS').loQueTeToco).toBe(15000);
  expect(gruposConGasto(f, '2026-02', 'ARS').map(g => [g.id, g.total])).toEqual([[nuevo, 30000]]);
});

it('una cuota que vence justo al traspasar cuenta una sola vez', () => {
  reloj(d(2, 10));
  const { t: a } = traspasar(con('a'));
  reloj(d(2, 15));
  const b = enviar(a, abrir(con('b')));
  expect(saldos(abrir(a), abrir(b))).toEqual([65000, 65000]);
});

it.each([
  ['adelantado', 3_600_000],
  ['atrasado', -3_600_000],
])('con el reloj del aparato %s respecto del de sync, cuenta una sola vez', (_n, desfase) => {
  // Entre los dos relojes cae el vencimiento.
  reloj(d(2, 10) + desfase / 2);
  jest.spyOn(reloj109, 'syncedNow').mockImplementation(() => Date.now() - desfase);
  let { t: a } = traspasar(abrir(con('a')));
  reloj(d(2, 15));
  a = abrir(a);
  const b = abrir(enviar(a, abrir(con('b'))));
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

/** Como traspasó la 1.0.9: la plantilla conserva el id y pasa al grupo nuevo. */
function traspasado109(t: Telefono, yoTraspase: boolean): Telefono {
  const nuevo = grupo({ id: 'g-109', name: 'Viaje (2)', createdAt: d(1, 20), updatedAt: d(1, 20) });
  const arrastre = gasto({
    id: 'uuid-arrastre', groupId: 'g-109', amount: 50000, date: d(1, 20), createdAt: d(1, 20),
    splits: [{ userId: 'b', amount: 50000, isPaid: false }],
  });
  return {
    ...t,
    groups: [grupo({ supersededByGroupId: 'g-109' }), nuevo],
    expenses: [...t.expenses, arrastre],
    archivedIds: ['g-viejo'], reasons: { 'g-viejo': 'limit' },
    // La mudanza no llegaba a los demás: su copia sigue en el viejo.
    recurring: yoTraspase ? [tpl({ groupId: 'g-109' })] : [tpl()],
  };
}

it('traspaso hecho con 1.0.9: ninguna cuota se pierde ni se duplica', () => {
  const antesDeEnterarse = { ...con('b') };
  reloj(d(2, 15));
  const sinEnterarse = abrir(antesDeEnterarse);
  const a = abrir(traspasado109(con('a'), true));
  const base = traspasado109(sinEnterarse, false);
  const b = abrir(enviar(a, base));
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

it('una cuota de un reloj adelantado que ya se había recibido no se vuelve a crear', () => {
  reloj(d(2, 10));
  const deB = abrir(con('b'));
  reloj(d(2, 10) - 3_600_000);
  // Sólo llega el gasto: la plantilla de A todavía no avanzó.
  let { t: a } = traspasar({ ...con('a'), expenses: deB.expenses });
  reloj(d(2, 15));
  a = abrir(a);
  const b = abrir(enviar(a, deB));
  expect(saldos(a, b)).toEqual([65000, 65000]);
});

it('una cuota sin plantilla heredera se cuenta como siempre, y un id ilegible también', () => {
  const { t } = traspasar(con('a'));
  const sueltas = ['rec_otra_' + d(2, 10), 'rec_sinfecha'].map(id => gasto({
    id, amount: 1000, date: d(2, 10), createdAt: d(2, 10),
    splits: [{ userId: 'b', amount: 1000, isPaid: false }],
  }));
  expect(casilleros({ ...t, expenses: [...t.expenses, ...sueltas] }).leDeben).toBe(52000);
});

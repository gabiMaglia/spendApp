/**
 * T-311: el traspaso no duplica deuda ni gasto. Dos teléfonos (A traspasa, B
 * recibe) contra un buzón en memoria: publica y drena el código real, y A sólo
 * publica lo que de verdad programó publicar.
 */
import { renderHook } from '@testing-library/react-native';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzones = new Map<string, { seq: number; payload: string; sender: string; ckey?: string }[]>();
  let seq = 0;
  return {
    __reset: () => { buzones.clear(); seq = 0; },
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string, sender: string, _c?: boolean, ckey?: string) => {
      const lista = buzones.get(topic) ?? [];
      lista.push({ seq: ++seq, payload, sender, ckey });
      buzones.set(topic, lista);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, since: number) => {
      const lista = (buzones.get(topic) ?? []).filter(e => e.seq > since);
      return { ok: true, envelopes: lista, cursor: lista.length ? lista[lista.length - 1].seq : since };
    },
    deleteMyEnvelopes: async () => ({ ok: true }),
  };
});
jest.mock('@/src/sync/confianza/authorHealth', () => ({
  ...jest.requireActual('@/src/sync/confianza/authorHealth'),
  observeAuthor: jest.fn(async () => 'ok'),
}));
jest.mock('@/src/sync/confianza/authorKeys', () => ({
  ...jest.requireActual('@/src/sync/confianza/authorKeys'), refreshPendingAuthors: jest.fn(async () => {}),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { usePersonalStore, toMonthKey } from '@/src/store/personalStore';
import { useGroupsTotalBalance } from '@/src/store/selectoresDeDeuda';
import { rehydrateForActiveUser } from '@/src/store/session';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { movimientosDerivados, derivadosDelGrupo } from '@/src/algorithms/movimientosDerivados';
import { metricasDelMes } from '@/src/algorithms/metricasDelMes';
import { gruposConGasto, quienPone } from '@/src/algorithms/quienPone';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { applyBackup, buildBackup } from '@/src/services/backup';
import { publishToGroup, drainGroup } from '@/src/sync/motor/relaySync';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import { armarComoDelta } from '@/src/test-utils/armarComoDelta';
import type { Expense, Group, User } from '@/src/types/models';

const relay = jest.requireMock('@/src/sync/adaptadores/supabase/relay') as { __reset: () => void };
const engine = jest.requireMock('@/src/sync/motor/relayEngine') as { schedulePublish: jest.Mock };

const HOY = Date.now();
const MES_VIEJO = new Date(2026, 4, 10).getTime();
const mesViejo = toMonthKey(MES_VIEJO);
const mesActual = toMonthKey(HOY);

const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g-viejo', name: 'Viaje', memberIds: ['a', 'b'], currency: 'ARS',
  miembros: { a: { estado: 'in', at: 1 }, b: { estado: 'in', at: 1 } },
  createdAt: 1, createdById: 'a', updatedAt: 1, isDeleted: false, ...over,
});

const gasto = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g-viejo', description: 'Cena', amount: 100000, currency: 'ARS', paidById: 'a',
  splits: [{ userId: 'a', amount: 50000, isPaid: true }, { userId: 'b', amount: 50000, isPaid: false }],
  splitMode: 'equal', category: 'food', date: MES_VIEJO, createdAt: MES_VIEJO, createdById: 'a',
  updatedAt: MES_VIEJO, isDeleted: false, ...over,
});

// ── Dos teléfonos en un proceso ─────────────────────────────────────────────

type Telefono = ReturnType<typeof foto>;

function foto() {
  return {
    user: useAuthStore.getState().currentUser,
    groups: useGroupStore.getState().groups,
    expenses: useExpenseStore.getState().expenses,
    payments: usePaymentStore.getState().payments,
    users: useUserStore.getState().users,
    recurring: useRecurringStore.getState().recurring,
    comments: useCommentStore.getState().comments,
    archivedIds: useArchiveStore.getState().archivedIds,
    reasons: useArchiveStore.getState().reasons,
    personal: usePersonalStore.getState().entries,
  };
}

function usar(t: Telefono) {
  useAuthStore.setState({ currentUser: t.user });
  useGroupStore.setState({ groups: t.groups });
  useExpenseStore.setState({ expenses: t.expenses });
  usePaymentStore.setState({ payments: t.payments });
  useUserStore.setState({ users: t.users });
  useRecurringStore.setState({ recurring: t.recurring });
  useCommentStore.setState({ comments: t.comments });
  useArchiveStore.setState({ archivedIds: t.archivedIds, reasons: t.reasons });
  usePersonalStore.setState({ entries: t.personal });
}

const telefono = (id: string): Telefono => ({
  user: { id } as User, groups: [grupo()], expenses: [gasto()], payments: [], users: [],
  recurring: [], comments: [], archivedIds: [], reasons: {}, personal: [],
});

// ── Lo que se ve en pantalla ───────────────────────────────────────────────

const deuda = (me: string) => renderHook(() => useGroupsTotalBalance(me)).result.current;
const debe = (me: string) => deuda(me).reduce((t, d) => t + d.youOwe, 0);
const leDeben = (me: string) => deuda(me).reduce((t, d) => t + d.owedToYou, 0);
const personal = (me: string) => movimientosDerivados({
  expenses: useExpenseStore.getState().expenses, payments: usePaymentStore.getState().payments,
  groups: useGroupStore.getState().groups, me,
}).filter(m => m.kind === 'group_replicated').reduce((t, m) => t + m.amount, 0);
const fuentes = (me: string) => ({
  expenses: useExpenseStore.getState().expenses, personalEntries: [],
  groups: useGroupStore.getState().groups, archivedIds: useArchiveStore.getState().archivedIds, me,
});
const metrica = (me: string, mes: string) => metricasDelMes(fuentes(me), mes, 'ARS').loQueTeToco;
const archivado = (id: string) => useArchiveStore.getState().archiveReason(id);

/** A traspasa y publica SÓLO lo que la app programó publicar. */
async function traspasarEnA(a: Telefono, viejoId = 'g-viejo'): Promise<{ a: Telefono; nuevo: Group }> {
  usar(a);
  engine.schedulePublish.mockClear();
  const nuevo = traspasarGrupo(useGroupStore.getState().getById(viejoId)!, 'Saldo anterior', 'a');
  const programados = new Set(engine.schedulePublish.mock.calls.map(c => c[0] as string));
  for (const id of programados) await publishToGroup(id, 'a', 'devA');
  return { a: foto(), nuevo };
}

async function bajar(groupId: string, me = 'b') {
  const r = await drainGroup(groupId, me, 'devB', 0);
  expect(r.ok).toBe(true);
}

beforeEach(async () => {
  relay.__reset();
  engine.schedulePublish.mockClear();
  useGroupKeyStore.setState({ keys: [] });
  useGroupKeyStore.getState().ensureKey('g-viejo');
  usar(telefono('a'));
  await publishToGroup('g-viejo', 'a', 'devA');
});

describe.each([
  ['viejo y después nuevo', ['viejo', 'nuevo']],
  ['nuevo y después viejo', ['nuevo', 'viejo']],
])('A traspasa y B recibe: %s', (_nombre, orden) => {
  it('B sigue debiendo 500, no 1.000', async () => {
    const { nuevo } = await traspasarEnA(telefono('a'));
    usar(telefono('b'));
    expect(debe('b')).toBe(50000);

    for (const cual of orden) await bajar(cual === 'viejo' ? 'g-viejo' : nuevo.id);

    expect(archivado('g-viejo')).toBe('limit');
    expect(debe('b')).toBe(50000);
  });
});

it('Personal de A: 1.000 antes y después del traspaso', async () => {
  usar(telefono('a'));
  expect(personal('a')).toBe(100000);
  await traspasarEnA(telefono('a'));
  expect(personal('a')).toBe(100000);
  expect(leDeben('a')).toBe(50000);
});

it('Métricas de A y B: iguales antes y después, cada consumo en su mes', async () => {
  const { a, nuevo } = await traspasarEnA(telefono('a'));
  usar(telefono('b'));
  await bajar('g-viejo');
  await bajar(nuevo.id);
  const b = foto();

  for (const [t, me] of [[a, 'a'], [b, 'b']] as const) {
    usar(t);
    expect(metrica(me, mesViejo)).toBe(50000);
    expect(metrica(me, mesActual)).toBe(0);
    expect(gruposConGasto(fuentes(me), mesViejo, 'ARS')).toEqual([{ id: 'g-viejo', name: 'Viaje', total: 100000 }]);
    expect(gruposConGasto(fuentes(me), mesActual, 'ARS')).toEqual([]);
    expect(quienPone(useExpenseStore.getState().expenses, nuevo.id, mesActual, 'ARS', me, useGroupStore.getState().groups)).toEqual([]);
  }
});

it('sin el grupo sucesor en el teléfono no archiva: la deuda no desaparece', async () => {
  await traspasarEnA(telefono('a'));
  usar(telefono('b'));
  await bajar('g-viejo');
  expect(useGroupStore.getState().getById('g-viejo')?.supersededByGroupId).toBeDefined();
  expect(archivado('g-viejo')).toBeNull();
  expect(debe('b')).toBe(50000);
});

it('con el sucesor borrado, o sin ser yo miembro, no archiva', async () => {
  for (const sucesor of [
    grupo({ id: 'g-nuevo', isDeleted: true }),
    grupo({ id: 'g-nuevo', memberIds: ['a'], miembros: { a: { estado: 'in', at: 1 } } }),
  ]) {
    usar({ ...telefono('b'), groups: [grupo({ supersededByGroupId: 'g-nuevo' }), sucesor] });
    applyDelta(armarComoDelta('g-viejo', 'a'), 'b');
    expect(archivado('g-viejo')).toBeNull();
  }
});

/**
 * La ventana: el sucesor llega por un cubo y su gasto de traspaso por otro. Con
 * el viejo todavía con saldo, archivarlo ahí dejaría la deuda en cero.
 */
it('llegó el grupo sucesor pero todavía no su gasto de traspaso: el viejo sigue contando', async () => {
  const { a, nuevo } = await traspasarEnA(telefono('a'));
  usar(a);
  const delNuevo = armarComoDelta(nuevo.id, 'a');
  const delViejo = armarComoDelta('g-viejo', 'a');

  usar(telefono('b'));
  applyDelta(delViejo, 'b');
  applyDelta({ ...delNuevo, expenses: [] }, 'b');
  expect(archivado('g-viejo')).toBeNull();
  expect(debe('b')).toBe(50000);

  applyDelta(delNuevo, 'b');
  expect(archivado('g-viejo')).toBe('limit');
  expect(debe('b')).toBe(50000);
});

it('un grupo saldado no genera gasto de traspaso y se archiva igual', async () => {
  const saldado = { id: 'p1', groupId: 'g-viejo', fromUserId: 'b', toUserId: 'a', amount: 50000,
    currency: 'ARS' as const, date: MES_VIEJO, createdAt: MES_VIEJO, createdById: 'b', updatedAt: MES_VIEJO, isDeleted: false };
  const { a, nuevo } = await traspasarEnA({ ...telefono('a'), payments: [saldado] });
  usar(a);
  expect(useExpenseStore.getState().expenses.filter(e => e.groupId === nuevo.id)).toEqual([]);
  const delNuevo = armarComoDelta(nuevo.id, 'a');
  const delViejo = armarComoDelta('g-viejo', 'a');

  usar({ ...telefono('b'), payments: [saldado] });
  applyDelta(delViejo, 'b');
  applyDelta(delNuevo, 'b');
  expect(archivado('g-viejo')).toBe('limit');
});

it('un viejo archivado a mano pasa a limit', async () => {
  const { a, nuevo } = await traspasarEnA(telefono('a'));
  usar(a);
  const delNuevo = armarComoDelta(nuevo.id, 'a');
  const delViejo = armarComoDelta('g-viejo', 'a');
  usar({ ...telefono('b'), archivedIds: ['g-viejo'], reasons: { 'g-viejo': 'manual' } });
  applyDelta(delNuevo, 'b');
  applyDelta(delViejo, 'b');
  expect(archivado('g-viejo')).toBe('limit');
  expect(metrica('b', mesViejo)).toBe(50000);
});

it('traspasos encadenados: sin doble cuenta en ningún nivel', async () => {
  const primero = await traspasarEnA(telefono('a'));
  const segundo = await traspasarEnA(primero.a, primero.nuevo.id);
  expect(personal('a')).toBe(100000);
  expect(leDeben('a')).toBe(50000);

  usar(telefono('b'));
  await bajar('g-viejo');
  await bajar(segundo.nuevo.id);
  await bajar(primero.nuevo.id);

  expect(archivado('g-viejo')).toBe('limit');
  expect(archivado(primero.nuevo.id)).toBe('limit');
  expect(archivado(segundo.nuevo.id)).toBeNull();
  expect(debe('b')).toBe(50000);
  expect(metrica('b', mesViejo)).toBe(50000);
  expect(metrica('b', mesActual)).toBe(0);
});

// ── Traspasos ya hechos en la 1.0.9 o anteriores (gasto con id UUID) ────────

const CREADO = new Date(2026, 5, 1).getTime();
const viejoMarcado = () => grupo({ supersededByGroupId: 'g-nuevo' });
const sucesorViejo = () => grupo({ id: 'g-nuevo', name: 'Viaje (2)', createdAt: CREADO, updatedAt: CREADO });
const carry109 = () => gasto({
  id: '5b0b6c4e-0000-4000-8000-000000000001', groupId: 'g-nuevo', description: 'Saldo anterior',
  amount: 50000, paidById: 'a', payers: [{ userId: 'a', amount: 50000 }],
  splits: [{ userId: 'b', amount: 50000, isPaid: false }], splitMode: 'custom', category: 'other',
  date: CREADO + 1, createdAt: CREADO + 1, updatedAt: CREADO + 1,
});

function sembrarTraspaso109(me: string) {
  usar(telefono(me));
  useAuthStore.setState({ currentUser: { id: me, name: me } as User });
  // Disco limpio y una primera hidratación en vacío: deja corridas las
  // migraciones de la cuenta, sin restos de los tests anteriores.
  flushScopedWrites();
  (['groups', 'expenses', 'payments', 'recurring'] as const).forEach(x => createSecureStorage(x).clearAll());
  rehydrateForActiveUser();
  useGroupStore.setState({ groups: [] });
  useExpenseStore.setState({ expenses: [] });
  useGroupStore.getState().mergeGroups([viejoMarcado(), sucesorViejo()]);
  useExpenseStore.getState().mergeExpenses([gasto(), carry109()]);
  useGroupKeyStore.setState({ keys: [] });
  useGroupKeyStore.getState().ensureKey('g-viejo');
  useGroupKeyStore.getState().ensureKey('g-nuevo');
  flushScopedWrites();
  useArchiveStore.getState().restore([], {});
}

it('al hidratar repara un traspaso viejo (id UUID) y vuelve a publicar la marca una sola vez', () => {
  sembrarTraspaso109('a');
  engine.schedulePublish.mockClear();
  rehydrateForActiveUser();

  expect(archivado('g-viejo')).toBe('limit');
  expect(leDeben('a')).toBe(50000);
  expect(personal('a')).toBe(100000);
  expect(metrica('a', mesViejo)).toBe(50000);
  expect(metrica('a', toMonthKey(CREADO))).toBe(0);
  const delViejo = () => engine.schedulePublish.mock.calls.filter(c => c[0] === 'g-viejo').length;
  expect(delViejo()).toBe(1);

  rehydrateForActiveUser();
  expect(delViejo()).toBe(1);
});

it('salir del sucesor no congela el traspaso como gasto', () => {
  usar(telefono('a'));
  const p = {
    expenses: [carry109()], payments: [], groups: [viejoMarcado(), sucesorViejo()], me: 'a',
  };
  expect(derivadosDelGrupo({ ...p, groupId: 'g-nuevo' })).toEqual([]);
});

it('después de restaurar un respaldo anterior al arreglo, el viejo queda archivado', () => {
  sembrarTraspaso109('a');
  const respaldo = buildBackup();
  applyBackup({ ...respaldo, archived: { ids: [], reasons: {} } });
  expect(archivado('g-viejo')).toBe('limit');
  expect(debe('b')).toBe(50000);
  expect(leDeben('a')).toBe(50000);
});

it('el gasto de traspaso nuevo tiene id determinista y el mismo reparto que antes', async () => {
  const { a, nuevo } = await traspasarEnA(telefono('a'));
  const carry = a.expenses.find(e => e.groupId === nuevo.id)!;
  expect(carry.id).toBe(`tra_${nuevo.id}_ARS`);
  expect(carry.splitMode).toBe('custom');
});

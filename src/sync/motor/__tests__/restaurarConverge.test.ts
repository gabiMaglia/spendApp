/**
 * T-318 (SYN-4): restaurar un respaldo en el mismo teléfono tiene que dejar a
 * éste, al otro miembro y a un aparato nuevo con lo mismo, incluido lo que uno
 * cargó DESPUÉS del respaldo.
 *
 * A es «este teléfono» (lee por `drainNow`, con su cursor). B y C son otros
 * aparatos: leen con `drainGroup` y su propio `device_id`, sin escribir
 * cursores acá (que cambiarían la exclusión de A).
 * Buzón en memoria con la semántica del SQL: compactación por (emisor, ckey)
 * y exclusión opcional del emisor propio.
 */
type Env = { seq: number; topic: string; payload: string; sender: string; ckey?: string };
let mockMailbox: Env[] = [];
let mockSeq = 0;
/** Tamaño de página del servidor y en qué pedido se corta la red (0 = nunca). */
let mockPagina = 1000;
let mockCortarEn = 0;
let mockPedidos = 0;

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/services/notifications', () => ({ announce: jest.fn(async () => {}) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  isRelayConfigured: () => true,
  MAX_PAYLOAD_BYTES: 1048576,
  sendEnvelope: jest.fn(async (topic: string, payload: string, sender: string, _c: boolean, ckey?: string) => {
    mockSeq++;
    mockMailbox = mockMailbox.filter(e => !(e.topic === topic && e.sender === sender && e.ckey === ckey));
    mockMailbox.push({ seq: mockSeq, topic, payload, sender, ckey });
    return { ok: true, seq: mockSeq };
  }),
  fetchSince: jest.fn(async (topic: string, since: number, exclude?: string) => {
    mockPedidos++;
    if (mockPedidos === mockCortarEn) return { ok: false, reason: 'network' };
    const todos = mockMailbox.filter(e => e.topic === topic && e.seq > since && e.sender !== exclude)
      .sort((a, b) => a.seq - b.seq);
    const envelopes = todos.slice(0, mockPagina);
    return {
      ok: true, envelopes, more: todos.length > envelopes.length,
      cursor: envelopes.length ? envelopes[envelopes.length - 1]!.seq : since,
    };
  }),
  subscribeTopic: jest.fn(() => () => {}),
  getRelayClient: () => null,
}));

import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites, discardScopedWrites } from '@/src/store/userScope';
import { drainGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { publishNow, cancelPendingPublishes } from '@/src/sync/motor/agendaDePublicacion';
import { deviceId } from '@/src/sync/motor/cursor';
import { estaPendienteDeDrenaje, limpiarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { olvidarFallosDeAplicacion } from '@/src/sync/nucleo/drainFailures';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';
import { buildBackup, serializeBackup, parseBackup, applyBackup, type BackupFile } from '@/src/services/backup';

const G = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-1111-4111-8111-111111111111';
const E1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const E2 = 'bbbbbbbb-1111-4111-8111-111111111111';
const P1 = 'dddddddd-1111-4111-8111-111111111111';
const t0 = Date.now() - 100000;

const user = (id: string) => ({ id, name: id, email: '', authProvider: 'guest' }) as any;
const group = (id = G) => ({
  id, name: 'g', currency: 'USD', memberIds: ['A', 'B', 'C'],
  miembros: Object.fromEntries(['A', 'B', 'C'].map(i => [i, { at: t0, activo: true }])),
  createdById: 'A', createdAt: t0, updatedAt: t0, isDeleted: false,
}) as any;
const gasto = (id: string, over: object = {}) => ({
  id, groupId: G, description: id.slice(0, 4), amount: 100, currency: 'USD', paidById: 'A', splitMode: 'equal',
  splits: [{ userId: 'A', amount: 100 }], category: 'other', date: t0, createdAt: t0, createdById: 'A',
  updatedAt: t0, isDeleted: false, ...over,
}) as any;
const pago = () => ({
  id: P1, groupId: G, fromUserId: 'B', toUserId: 'A', amount: 50, currency: 'USD', date: t0, createdAt: t0,
  createdById: 'A', updatedAt: t0, isDeleted: false,
}) as any;

const STORES = [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useCommentStore, useRecurringStore];
function hydrateAll() {
  for (const s of STORES) (s.getState() as any).hydrate();
  useGroupKeyStore.getState().hydrate();
}
function login(id: string) {
  flushScopedWrites();
  useAuthStore.setState({ currentUser: user(id) });
  hydrateAll();
}
const asentar = () => new Promise(r => setTimeout(r, 30));

let claves: any[];
let topic: string;
let cursorB = 0;

async function entrar(uid: string, grupos = [G]) {
  login(uid);
  useGroupKeyStore.getState().adoptKeys(claves.filter(c => grupos.includes(c.groupId)));
  useGroupStore.getState().mergeGroups(grupos.map(group));
  flushScopedWrites();
  await asentar();
  for (const id of grupos) limpiarPendienteDeDrenaje(id);
  if (uid !== 'A') olvidarQueLeyoAca(uid);
}

/** B y C son OTROS aparatos: su estado de lectura no existe en este teléfono. */
function olvidarQueLeyoAca(uid: string) {
  const s = createSecureStorage('groupkeys');
  for (const k of s.getAllKeys()) if (k.startsWith('cursor::') && k.endsWith(`::u:${uid}`)) s.delete(k);
}

/** Lo que ve cada uno: gastos (con su lápida) y pagos. */
const estado = () => ({
  gastos: useExpenseStore.getState().expenses.map(e => `${e.id.slice(0, 2)}${e.isDeleted ? '†' : ''}:${e.amount}`).sort(),
  pagos: usePaymentStore.getState().payments.map(p => p.id.slice(0, 2)).sort(),
});

/** B baja lo pendiente con su propio cursor. */
async function bBaja() {
  login('B');
  const r = await drainGroup(G, 'B', 'dev_B', cursorB);
  if (r.ok) cursorB = r.cursor;
  return estado();
}

/** Un aparato recién emparejado, que lee el buzón desde cero. */
async function aparatoNuevo() {
  discardScopedWrites();
  for (const b of ['groups', 'expenses', 'payments', 'users', 'comments'] as const) {
    const s = createSecureStorage(b);
    for (const k of s.getAllKeys()) if (k.endsWith('::u:C')) s.delete(k);
  }
  const nucleo = createStorage('sync-relay-core');
  for (const k of nucleo.getAllKeys()) if (k.endsWith('::u:C')) nucleo.delete(k);
  await entrar('C');
  await drainGroup(G, 'C', 'dev_C', 0);
  return estado();
}

/** A: un gasto antes del respaldo; devuelve el archivo tal como se guarda. */
async function respaldar(grupos = [G]): Promise<BackupFile> {
  await entrar('B');
  await entrar('A', grupos);
  useExpenseStore.getState().mergeExpenses([gasto(E1)]);
  expect((await publishNow(G)).ok).toBe(true);
  await bBaja();
  login('A');
  return parseBackup(serializeBackup(buildBackup()));
}

/** A, después del respaldo: otro gasto, un pago y el borrado del primero. */
async function seguirUsando(): Promise<void> {
  login('A');
  useExpenseStore.getState().mergeExpenses([
    gasto(E1, { isDeleted: true, deletedById: 'A', updatedAt: t0 + 10 }),
    gasto(E2, { amount: 250, updatedAt: t0 + 10, createdAt: t0 + 10 }),
  ]);
  usePaymentStore.getState().mergePayments([pago()]);
  expect((await publishNow(G)).ok).toBe(true);
}

const TODO = { gastos: ['aa†:100', 'bb:250'], pagos: ['dd'] };

async function restaurar(backup: BackupFile) {
  login('A');
  applyBackup(backup);
  await asentar();
}

beforeEach(async () => {
  mockMailbox = []; mockSeq = 0; mockPagina = 1000; mockCortarEn = 0; mockPedidos = 0; cursorB = 0;
  discardScopedWrites();
  olvidarFallosDeAplicacion();
  for (const b of ['groups', 'expenses', 'payments', 'users', 'comments', 'recurring', 'groupkeys', 'auth'] as const) {
    createSecureStorage(b as any).clearAll();
  }
  createStorage('sync-relay-core').clearAll();
  useAuthStore.setState({ currentUser: user('semilla') });
  hydrateAll();
  useGroupKeyStore.getState().ensureKey(G);
  useGroupKeyStore.getState().ensureKey(G2);
  claves = [...useGroupKeyStore.getState().keys];
  const k = claves.find(c => c.groupId === G);
  topic = await deriveTopic(fromHex(k.key), k.epoch);
  useAuthStore.setState({ currentUser: null });
});
afterEach(() => { cancelPendingPublishes(); discardScopedWrites(); });

describe('T-318 · restaurar en el mismo teléfono converge', () => {
  it('recupera lo propio posterior al respaldo, sin que nadie publique nada', async () => {
    const backup = await respaldar();
    await seguirUsando();
    expect(await bBaja()).toEqual(TODO);

    await restaurar(backup);
    await drainNow(G);

    expect(estado()).toEqual(TODO);
    expect(await bBaja()).toEqual(TODO);
    expect(await aparatoNuevo()).toEqual(TODO);
  });

  it('si nadie lo había bajado, no se pierde al volver a publicar', async () => {
    const backup = await respaldar();
    await seguirUsando();

    await restaurar(backup);
    await drainNow(G);
    expect((await publishNow(G)).ok).toBe(true);

    expect(estado()).toEqual(TODO);
    expect(await bBaja()).toEqual(TODO);
    expect(await aparatoNuevo()).toEqual(TODO);
  });

  it('con el buzón leído a medias (se cortó la red) sigue pidiendo lo propio', async () => {
    const backup = await respaldar();
    await seguirUsando();
    await restaurar(backup);
    mockPagina = 1;
    mockCortarEn = mockPedidos + 2;

    await drainNow(G);
    expect(estaPendienteDeDrenaje(G)).toBe(true);
    await drainNow(G);

    expect(estado()).toEqual(TODO);
  });

  it('no publica NINGÚN grupo del respaldo antes de haberlo leído', async () => {
    const backup = await respaldar([G, G2]);
    login('A');

    applyBackup(backup);

    // Sin esperar nada: un debounce de 0 ms no puede ganarle a la marca.
    expect(estaPendienteDeDrenaje(G)).toBe(true);
    expect(estaPendienteDeDrenaje(G2)).toBe(true);
    await asentar();
  });

  it('una publicación ya en camino al restaurar no pisa lo que falta leer', async () => {
    const backup = await respaldar();
    await seguirUsando();
    login('A');

    const enCamino = publishNow(G); // pasó la guarda antes de restaurar
    applyBackup(backup);

    expect(await enCamino).toEqual({ ok: false, reason: 'pending_drain' });
    await asentar();
    await drainNow(G);
    expect(estado()).toEqual(TODO);
    expect(await aparatoNuevo()).toEqual(TODO);
  });

  it('el aviso de cuenta borrada sale igual con la lectura pendiente', async () => {
    const backup = await respaldar();
    await restaurar(backup);

    expect((await publishNow(G, { forzar: true })).ok).toBe(true);
  });

  it('terminada la lectura, vuelve a no bajar lo propio', async () => {
    const backup = await respaldar();
    await restaurar(backup);
    await drainNow(G);
    const { fetchSince } = jest.requireMock('@/src/sync/adaptadores/supabase/relay');
    (fetchSince as jest.Mock).mockClear();

    await drainNow(G);

    expect(fetchSince).toHaveBeenCalledWith(topic, expect.any(Number), deviceId(), expect.any(Number));
  });
});

describe('T-318 · quien actualiza con un respaldo ya restaurado', () => {
  it('la primera lectura trae lo propio que todavía está en el buzón', async () => {
    await respaldar();
    await seguirUsando();
    // Lo que dejó 1.0.9 al restaurar: stores del respaldo y el cursor viejo.
    login('A');
    useExpenseStore.setState({ expenses: [gasto(E1)] });
    usePaymentStore.setState({ payments: [] });
    const s = createSecureStorage('groupkeys');
    for (const k of s.getAllKeys()) if (k.startsWith('cursor::')) s.delete(k);
    s.set(`cursor::${topic}`, String(mockSeq));

    await drainNow(G);

    expect(estado()).toEqual(TODO);
  });
});

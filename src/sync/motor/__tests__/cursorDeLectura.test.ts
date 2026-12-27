/**
 * T-315 (SYN-2, SYN-3, SYN-5): el estado de lectura del buzón tiene el mismo
 * alcance que los datos (la cuenta) y se guarda DESPUÉS de ellos.
 * Buzón en memoria con la semántica del SQL: compactación por (emisor, ckey)
 * y exclusión opcional del emisor propio.
 */
type Env = { seq: number; topic: string; payload: string; sender: string; ckey?: string };
let mockMailbox: Env[] = [];
let mockSeq = 0;
let mockAlLeer: ((since: number) => void) | null = null;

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
    const envelopes = mockMailbox.filter(e => e.topic === topic && e.seq > since && e.sender !== exclude)
      .sort((a, b) => a.seq - b.seq);
    mockAlLeer?.(since);
    return { ok: true, envelopes, cursor: envelopes.length ? envelopes[envelopes.length - 1]!.seq : since, more: false };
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
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { publishNow, cancelPendingPublishes } from '@/src/sync/motor/agendaDePublicacion';
import { estaPublicacionPendiente, marcarPublicacionPendiente } from '@/src/sync/motor/publicacionPendiente';
import { readCursor, readCursorDeContactos, writeCursor, deviceId } from '@/src/sync/motor/cursor';
import { limpiarPendienteDeDrenaje, marcarConTopic } from '@/src/sync/motor/pendingDrain';
import { olvidarFallosDeAplicacion } from '@/src/sync/nucleo/drainFailures';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';
import { announce } from '@/src/services/notifications';
import { sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';

const G = '11111111-1111-4111-8111-111111111111';
const E1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const E2 = 'bbbbbbbb-1111-4111-8111-111111111111';
const C1 = 'cccccccc-1111-4111-8111-111111111111';
const C2 = 'dddddddd-1111-4111-8111-111111111111';
const t0 = Date.now() - 100000;

const user = (id: string) => ({ id, name: id, email: '', authProvider: 'guest' }) as any;
const group = () => ({
  id: G, name: 'g', currency: 'USD', memberIds: ['A', 'B', 'C'],
  miembros: Object.fromEntries(['A', 'B', 'C'].map(i => [i, { at: t0, activo: true }])),
  createdById: 'A', createdAt: t0, updatedAt: t0, isDeleted: false,
}) as any;
const gasto = (id: string, by: string) => ({
  id, groupId: G, description: id.slice(0, 4), amount: 100, currency: 'USD', paidById: by, splitMode: 'equal',
  splits: [{ userId: by, amount: 100 }], category: 'other', date: t0, createdAt: t0, createdById: by,
  updatedAt: t0, isDeleted: false,
}) as any;
const comentario = () => ({
  id: C1, expenseId: E1, groupId: G, authorId: 'C', text: 'hola', createdAt: t0, updatedAt: t0, isDeleted: false,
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

let clave: { groupId: string; key: string; epoch: number };
let topic: string;

/** Entra a la cuenta, que es miembro del grupo y tiene la clave. */
async function entrarAlGrupo(uid: string) {
  login(uid);
  useGroupKeyStore.getState().adoptKeys([clave as any]);
  useGroupStore.getState().mergeGroups([group()]);
  flushScopedWrites();
  // Adoptar la clave marca «pendiente de drenaje» en diferido: se deja asentar.
  await new Promise(r => setTimeout(r, 20));
  limpiarPendienteDeDrenaje(G);
}

/** Publica desde OTRO teléfono, sin dejar rastro en las cuentas de éste. */
async function publicarDesdeOtroTelefono(expenses: any[], comments: any[] = [], aparato = 'dev_C') {
  const antes = useAuthStore.getState().currentUser?.id;
  await entrarAlGrupo('C');
  useExpenseStore.setState({ expenses });
  useCommentStore.setState({ comments });
  expect((await publishToGroup(G, 'C', aparato)).ok).toBe(true);
  discardScopedWrites();
  for (const b of ['expenses', 'comments', 'groups', 'users'] as const) {
    const s = createSecureStorage(b);
    for (const k of s.getAllKeys()) if (k.endsWith('::u:C')) s.delete(k);
  }
  if (antes) login(antes);
}

const ids = () => useExpenseStore.getState().expenses.map(e => e.id).sort();
const enDisco = (uid: string) => createSecureStorage('expenses').getString(`data_v1::u:${uid}`) ?? '';

beforeEach(async () => {
  mockMailbox = []; mockSeq = 0; mockAlLeer = null;
  discardScopedWrites();
  olvidarFallosDeAplicacion();
  for (const b of ['groups', 'expenses', 'payments', 'users', 'comments', 'recurring', 'groupkeys'] as const) {
    createSecureStorage(b).clearAll();
  }
  createStorage('sync-relay-core').clearAll();
  useAuthStore.setState({ currentUser: user('semilla') });
  hydrateAll();
  useGroupKeyStore.getState().ensureKey(G);
  clave = useGroupKeyStore.getState().getKey(G)! as any;
  topic = await deriveTopic(fromHex(clave.key), clave.epoch);
  useAuthStore.setState({ currentUser: null });
  jest.clearAllMocks();
});
let espias: jest.SpyInstance[] = [];
afterEach(() => {
  for (const e of espias) e.mockRestore();
  espias = [];
  cancelPendingPublishes(); discardScopedWrites();
});

describe('SYN-3 · los datos llegan a disco antes que el estado de lectura', () => {
  it('si el sistema mata la app después de drenar, el gasto ajeno está', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    await drainNow(G);

    discardScopedWrites(); // el SO mata el proceso: lo diferido no llega a disco
    hydrateAll();
    await drainNow(G);

    expect(ids()).toEqual([E1]);
  });

  it('nunca registra cursor ni rebanada aplicada con el gasto todavía en memoria', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    const prematuros: string[] = [];
    const vigilar = (s: any, esEstado: (k: string) => boolean) => {
      const original = s.set;
      const espia = jest.spyOn(s, 'set').mockImplementation(function (this: any, ...args: any[]) {
        const [k, v] = args;
        if (esEstado(k) && !enDisco('A').includes(E1)) prematuros.push(k);
        original.call(this, k, v);
      });
      espias.push(espia);
      return espia;
    };
    const a = vigilar(createStorage('sync-relay-core'), k => k.startsWith('appliedSlices'));
    // Cada `createSecureStorage` devuelve un proxy nuevo: se espía la clase.
    const b = vigilar(Object.getPrototypeOf(createSecureStorage('groupkeys')), k => k.startsWith('cursor::'));

    await drainNow(G);

    expect(a).toHaveBeenCalled();
    expect(b).toHaveBeenCalled();
    expect(prematuros).toEqual([]);
  });

  it('al publicar, el estado está en disco antes de registrar el cubo', async () => {
    await entrarAlGrupo('A');
    useExpenseStore.getState().mergeExpenses([gasto(E1, 'A')]);
    const s = createStorage('sync-relay-core');
    const original = s.set.bind(s);
    const prematuros: string[] = [];
    const espia = jest.spyOn(s, 'set').mockImplementation((k, v) => {
      if (k.startsWith('sliceLedger') && !enDisco('A').includes(E1)) prematuros.push(k);
      original(k, v);
    });
    espias.push(espia);

    await publishToGroup(G, 'A', deviceId());

    expect(espia).toHaveBeenCalled();
    expect(prematuros).toEqual([]);
  });
});

describe('SYN-2 · dos cuentas en un teléfono', () => {
  it('lo que leyó una cuenta no se lo salta la otra', async () => {
    await entrarAlGrupo('B');
    await drainNow(G);
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    await drainNow(G);
    expect(ids()).toEqual([E1]);

    login('B');
    await drainNow(G);

    expect(ids()).toEqual([E1]);
  });

  it('una cuenta recibe lo que la otra publicó desde este mismo teléfono', async () => {
    await entrarAlGrupo('B');
    await drainNow(G);
    await entrarAlGrupo('A');
    await drainNow(G);
    useExpenseStore.getState().mergeExpenses([gasto(E2, 'A')]);
    await publishToGroup(G, 'A', deviceId());

    login('B');
    await drainNow(G);

    expect(ids()).toEqual([E2]);
  });

  it('la que cargó y salió del grupo no deja a la otra sin lo suyo', async () => {
    await entrarAlGrupo('B');
    await publicarDesdeOtroTelefono([]);
    await drainNow(G);
    await entrarAlGrupo('A');
    await drainNow(G);
    useExpenseStore.getState().mergeExpenses([gasto(E2, 'A')]);
    await publishToGroup(G, 'A', deviceId());
    await marcarConTopic([G]); // lo que hace salir del grupo

    login('B');
    await drainNow(G);

    expect(ids()).toEqual([E2]);
  });

  it('lo que publicó una cuenta antes de actualizar lo recibe la primera lectura de la otra', async () => {
    await entrarAlGrupo('A');
    useExpenseStore.getState().mergeExpenses([gasto(E2, 'A')]);
    await publishToGroup(G, 'A', deviceId());
    await entrarAlGrupo('B');
    // 1.0.9 no dejaba cursor por cuenta.
    const s = createSecureStorage('groupkeys');
    for (const k of s.getAllKeys()) if (k.startsWith('cursor::')) s.delete(k);

    await drainNow(G);

    expect(ids()).toEqual([E2]);
  });

  it('cambiar de cuenta durante un envío no le deja a la que entra el registro de la otra', async () => {
    await entrarAlGrupo('OTRA');
    marcarPublicacionPendiente(G); // la que entra tiene lo suyo sin publicar
    await entrarAlGrupo('A');
    useExpenseStore.getState().mergeExpenses([gasto(E1, 'A')]);
    const enviar = sendEnvelope as jest.Mock;
    const normal = enviar.getMockImplementation()!;
    enviar.mockImplementationOnce((...args: unknown[]) => { login('OTRA'); return normal(...args); });

    await publishNow(G);

    expect(createStorage('sync-relay-core').getAllKeys().filter(k => k.endsWith('::u:OTRA'))).toEqual([]);
    expect(estaPublicacionPendiente(G)).toBe(true);
    login('A');
    expect(estaPublicacionPendiente(G)).toBe(true);
  });
});

describe('T-343 · lo aplicado que no se anota también se vuelca antes del cursor', () => {
  it('un sobre sin ckey (cliente viejo) sobrevive a que maten la app', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    mockMailbox = mockMailbox.map(({ ckey: _ckey, ...resto }) => resto);
    await entrarAlGrupo('A');

    await drainNow(G);
    discardScopedWrites();
    hydrateAll();

    expect(ids()).toEqual([E1]);
  });
});

describe('actualización desde el cursor viejo (sin cuenta)', () => {
  it('relee una vez desde cero y recupera lo que el cursor viejo se había saltado', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    createSecureStorage('groupkeys').set(`cursor::${topic}`, String(mockSeq));

    await drainNow(G);

    expect(ids()).toEqual([E1]);
    expect(readCursor(topic)).toBe(mockSeq);
  });

  it('releer lo que ya se tenía no avisa de nada ni publica', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')], [comentario()]);
    await entrarAlGrupo('A');
    await drainNow(G);
    const s = createSecureStorage('groupkeys');
    s.delete(`cursor::v2::${topic}::u:A`);
    s.set(`cursor::${topic}`, String(mockSeq));
    jest.clearAllMocks();

    await drainNow(G);

    expect(announce).not.toHaveBeenCalled();
    expect(sendEnvelope).not.toHaveBeenCalled();
    expect(ids()).toEqual([E1]);
  });

  it('el canal de contactos hereda su cursor viejo: el topic ya era de una sola cuenta', () => {
    login('A');
    createSecureStorage('groupkeys').set('cursor::contacto', '7');
    expect(readCursorDeContactos('contacto')).toBe(7);
    writeCursor('contacto', 9);
    expect(readCursorDeContactos('contacto')).toBe(9);
  });
});

describe('SYN-5 · la cuenta cambia a mitad de un drenaje', () => {
  /** Ni datos, ni cursor, ni rebanadas aplicadas en la cuenta que entró. */
  function nadaQuedoEnOtra() {
    flushScopedWrites();
    for (const b of ['expenses', 'comments', 'users'] as const) {
      const s = createSecureStorage(b);
      const guardado = s.getAllKeys().filter(k => k.endsWith('::u:OTRA')).map(k => s.getString(k)).join('');
      expect(guardado).not.toContain(E1);
      expect(guardado).not.toContain(C1);
    }
    expect(readCursor(topic)).toBe(0);
    expect(createStorage('sync-relay-core').getAllKeys().filter(k => k.endsWith('::u:OTRA'))).toEqual([]);
  }

  it('a mitad de una página no se aplica nada más', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    useGroupStore.setState({ groups: [{ ...group(), updatedAt: 1 }] });
    const off = useGroupStore.subscribe(() => { off(); queueMicrotask(() => login('OTRA')); });

    expect(await drainNow(G)).toBe(0);

    expect(useAuthStore.getState().currentUser?.id).toBe('OTRA');
    nadaQuedoEnOtra();
  });

  it('a mitad de reaplicar las retenidas, las que faltan no entran', async () => {
    // Dos emisores mandan un comentario cada uno, los dos ANTES que su gasto:
    // quedan retenidos y se reaplican al final, de a uno.
    await publicarDesdeOtroTelefono([gasto(E1, 'C')], [comentario()]);
    const delGasto = [...mockMailbox];
    const segundo = { ...comentario(), id: C2 };
    mockMailbox = [];
    await publicarDesdeOtroTelefono([gasto(E1, 'C')], [segundo], 'dev_D');
    const [a, b] = [await seqDelComentario(mockMailbox), await seqDelComentario(delGasto)];
    mockMailbox = [
      { ...mockMailbox.find(e => e.seq === a)!, seq: 0.1 },
      { ...delGasto.find(e => e.seq === b)!, seq: 0.2 },
      ...delGasto.filter(e => e.seq !== b),
    ];
    // La otra cuenta comparte el grupo y ya tiene el gasto: ahí sí podrían entrar.
    await entrarAlGrupo('OTRA');
    useExpenseStore.getState().mergeExpenses([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    const off = useCommentStore.subscribe((s) => {
      if (s.comments.length === 0) return;
      off(); queueMicrotask(() => login('OTRA'));
    });

    await drainNow(G);

    expect(useAuthStore.getState().currentUser?.id).toBe('OTRA');
    flushScopedWrites();
    const deOtra = createSecureStorage('comments').getString('data_v1::u:OTRA') ?? '';
    expect(deOtra).not.toContain(C1);
    expect(deOtra).not.toContain(C2);
  });

  it('a mitad de una relectura no se aplica nada', async () => {
    await publicarDesdeOtroTelefono([gasto(E1, 'C')]);
    await entrarAlGrupo('A');
    // Sólo llega el manifiesto: lo que declara se vuelve a pedir desde cero.
    writeCursor(topic, mockSeq - 1);
    let releyo = false;
    mockAlLeer = (since) => { if (since === 0) { releyo = true; login('OTRA'); } };

    await drainNow(G);

    expect(releyo).toBe(true);
    nadaQuedoEnOtra();
  });
});

/** Abre el buzón con la clave para saber cuál sobre es la rebanada de comentarios. */
async function seqDelComentario(buzon: Env[] = mockMailbox): Promise<number> {
  const { abrirSobre } = require('@/src/sync/nucleo/abrirSobre') as typeof import('@/src/sync/nucleo/abrirSobre');
  for (const e of buzon) {
    const a = abrirSobre(e as any, fromHex(clave.key), topic);
    if (a.tipo === 'rebanada' && a.delta.comments?.length) return e.seq;
  }
  throw new Error('sin rebanada de comentarios');
}

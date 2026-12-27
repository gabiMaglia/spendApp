/**
 * T-343: cada lugar que cruza un `await` comprueba que la cuenta siga siendo la
 * misma, y los contactos vuelcan a disco antes de avanzar su cursor. Un caso por
 * guarda; los del drenaje por páginas viven en `cursorDeLectura.test.ts`.
 */
type Env = { seq: number; topic: string; payload: string; sender: string; ckey?: string };
let mockMailbox: Env[] = [];
let mockSeq = 0;

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/services/notifications', () => ({ announce: jest.fn(async () => {}) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  isRelayConfigured: () => true,
  MAX_PAYLOAD_BYTES: 1048576,
  sendEnvelope: jest.fn(async (topic: string, payload: string, sender: string, _c: boolean, ckey?: string) => {
    mockSeq++;
    mockMailbox.push({ seq: mockSeq, topic, payload, sender, ckey });
    return { ok: true, seq: mockSeq };
  }),
  fetchSince: jest.fn(),
  subscribeTopic: jest.fn(() => () => {}),
  getRelayClient: () => null,
}));
jest.mock('@/src/sync/motor/relaySync', () => {
  const real = jest.requireActual('@/src/sync/motor/relaySync');
  return { ...real, drainGroup: jest.fn(real.drainGroup) };
});
jest.mock('@/src/sync/contactos/contactChannel', () => {
  const real = jest.requireActual('@/src/sync/contactos/contactChannel');
  return { ...real, drainContacts: jest.fn(real.drainContacts) };
});

import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useUserStore } from '@/src/store/userStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { ensureIdentity } from '@/src/store/identityStore';
import { flushScopedWrites, discardScopedWrites } from '@/src/store/userScope';
import { fetchSince, sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { publishToGroup, drainGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { releerFaltantes } from '@/src/sync/motor/relectura';
import { chequearManifiestos } from '@/src/sync/motor/chequeoManifiesto';
import { readCursor, readCursorDeContactos } from '@/src/sync/motor/cursor';
import { limpiarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { drainContacts, announceContact, ensureContactSecret, deriveContactTopic } from '@/src/sync/contactos/contactChannel';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { fetchAvatarIfMissing, publishAvatarIfOwn } from '@/src/sync/adaptadores/hushsplit/avatarTopic';
import { deriveTopic, sealEnvelope } from '@/src/sync/nucleo/envelopeCrypto';
import { signEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { abrirSobre } from '@/src/sync/nucleo/abrirSobre';
import { digestOfJson } from '@/src/sync/nucleo/manifest';
import { manifestGapFor, clearManifestGaps } from '@/src/sync/nucleo/manifestHealth';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';

const G = '11111111-1111-4111-8111-111111111111';
const E1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const C1 = 'cccccccc-1111-4111-8111-111111111111';
const t0 = Date.now() - 100000;

const user = (id: string) => ({ id, name: id, email: '', authProvider: 'guest' }) as any;
const group = () => ({
  id: G, name: 'g', currency: 'USD', memberIds: ['A', 'C', 'OTRA'],
  miembros: Object.fromEntries(['A', 'C', 'OTRA'].map(i => [i, { at: t0, activo: true }])),
  createdById: 'A', createdAt: t0, updatedAt: t0, isDeleted: false,
}) as any;
const gasto = () => ({
  id: E1, groupId: G, description: 'x', amount: 100, currency: 'USD', paidById: 'C', splitMode: 'equal',
  splits: [{ userId: 'C', amount: 100 }], category: 'other', date: t0, createdAt: t0, createdById: 'C',
  updatedAt: t0, isDeleted: false,
}) as any;

function login(id: string) {
  flushScopedWrites();
  useAuthStore.setState({ currentUser: user(id) });
  for (const s of [useGroupStore, useExpenseStore, useUserStore, useCommentStore]) (s.getState() as any).hydrate();
  useGroupKeyStore.getState().hydrate();
}

let clave: any;
let topic: string;

async function entrarAlGrupo(uid: string) {
  login(uid);
  useGroupKeyStore.getState().adoptKeys([clave]);
  useGroupStore.getState().mergeGroups([group()]);
  flushScopedWrites();
  await new Promise(r => setTimeout(r, 20));
  limpiarPendienteDeDrenaje(G);
}

const enDisco = (bucket: 'users' | 'expenses', uid: string) =>
  createSecureStorage(bucket).getString(`data_v1::u:${uid}`) ?? '';

/** Todo lo que hay en el buzón, como si lo devolviera el servidor. */
const respuesta = (envelopes: Env[]) => ({
  ok: true as const, envelopes, more: false,
  cursor: envelopes.length ? envelopes[envelopes.length - 1]!.seq : 0,
});

beforeEach(async () => {
  mockMailbox = []; mockSeq = 0;
  discardScopedWrites();
  clearManifestGaps();
  for (const b of ['groups', 'expenses', 'users', 'comments', 'groupkeys'] as const) createSecureStorage(b).clearAll();
  createStorage('sync-relay-core').clearAll();
  useAuthStore.setState({ currentUser: user('semilla') });
  useGroupKeyStore.getState().hydrate();
  useGroupKeyStore.getState().ensureKey(G);
  clave = useGroupKeyStore.getState().getKey(G)!;
  topic = await deriveTopic(fromHex(clave.key), clave.epoch);
  useAuthStore.setState({ currentUser: null });
  jest.mocked(fetchSince).mockReset().mockImplementation(async (t: string) =>
    respuesta(mockMailbox.filter(e => e.topic === t)) as any);
});
afterEach(() => discardScopedWrites());

/** C publica un gasto y un comentario; devuelve las rebanadas y el manifiesto. */
async function publicarDeC() {
  await entrarAlGrupo('C');
  useExpenseStore.setState({ expenses: [gasto()] });
  useCommentStore.setState({ comments: [{
    id: C1, expenseId: E1, groupId: G, authorId: 'C', text: 'hola', createdAt: t0, updatedAt: t0, isDeleted: false,
  } as any] });
  expect((await publishToGroup(G, 'C', 'dev_C')).ok).toBe(true);
  discardScopedWrites();
  await entrarAlGrupo('A');
  useExpenseStore.setState({ expenses: [] });
  useCommentStore.setState({ comments: [] });
  const abiertos = mockMailbox.map(e => abrirSobre(e as any, fromHex(clave.key), topic));
  return abiertos.find(a => a.tipo === 'manifiesto') as any;
}

describe('T-343 · la cuenta cambia en medio del drenaje', () => {
  it('drainNow: no escribe el cursor en la cuenta que entró, aunque comparta la clave', async () => {
    await entrarAlGrupo('OTRA');
    await entrarAlGrupo('A');
    jest.mocked(drainGroup).mockImplementationOnce(async () => {
      login('OTRA');
      return { ok: true, applied: 0, skipped: 0, cursor: 9, completo: true, alFondo: true };
    });
    const alLeer = jest.fn();

    await drainNow(G, alLeer);

    expect(readCursor(topic)).toBe(0);
    expect(alLeer).not.toHaveBeenCalled();
  });

  it('relectura: cambiado después de la primera pieza, la siguiente no entra', async () => {
    const manifiesto = await publicarDeC();
    let cambio = false;
    const off = useExpenseStore.subscribe(s => { if (s.expenses.length > 0) cambio = true; });

    const faltan = await releerFaltantes(
      G, 'A', undefined, topic, fromHex(clave.key), 'dev_C', manifiesto.manifest.entries, () => !cambio,
    );
    off();

    expect(useExpenseStore.getState().expenses).toHaveLength(1);
    expect(useCommentStore.getState().comments).toEqual([]);
    expect(faltan.length).toBeGreaterThan(0);
  });

  it('manifiesto: un hueco no se le anota a la cuenta que entró', async () => {
    const manifiesto = await publicarDeC();
    jest.mocked(fetchSince).mockResolvedValue(respuesta([]) as any);

    await chequearManifiestos(
      G, 'A', undefined, topic, fromHex(clave.key), clave, [manifiesto], new Map(), [], () => false,
    );

    expect(manifestGapFor(G)).toBeNull();
  });

  it('avatar: la foto pedida por una cuenta no se guarda en la otra', async () => {
    await entrarAlGrupo('A');
    useUserStore.getState().addOrUpdateUser({ ...user('Z'), createdAt: t0, updatedAt: t0, isDeleted: false });
    const foto = 'data:image/png;base64,AAAA';
    const payload = signEnvelope(sealEnvelope(fromHex(clave.key), foto), ensureIdentity().privateKey);
    jest.mocked(fetchSince).mockImplementation(async () => {
      login('OTRA');
      return respuesta([{ seq: 1, topic: 'foto', payload, sender: 'd' }]) as any;
    });

    await fetchAvatarIfMissing(G, 'Z', await digestOfJson(foto));
    flushScopedWrites();

    expect(enDisco('users', 'OTRA')).not.toContain('"Z"');
  });
});

describe('T-343 · publicar', () => {
  const foto = 'data:image/png;base64,AAAA';
  const registroDeOtra = () => createStorage('sync-relay-core').getAllKeys().filter(k => k.endsWith('::u:OTRA'));
  const conFotoPropia = async () => {
    await entrarAlGrupo('A');
    useUserStore.getState().addOrUpdateUser({ ...user('A'), avatar: foto, createdAt: t0, updatedAt: t0, isDeleted: false });
  };

  it('cambiada la cuenta mientras esperaba su turno, no arma ni manda nada', async () => {
    await entrarAlGrupo('A');
    jest.mocked(sendEnvelope).mockClear();

    const enCola = publishToGroup(G, 'A', 'dev_A');
    login('OTRA');

    expect(await enCola).toEqual({ ok: false, reason: 'network', detail: 'cambio_de_cuenta' });
    expect(sendEnvelope).not.toHaveBeenCalled();
  });

  it('la foto propia enviada por una cuenta no queda registrada en la otra', async () => {
    await conFotoPropia();
    const normal = jest.mocked(sendEnvelope).getMockImplementation()!;
    jest.mocked(sendEnvelope).mockImplementationOnce((...args) => { login('OTRA'); return normal(...args); });

    await publishAvatarIfOwn(G, 'A', 'dev_A');

    expect(registroDeOtra()).toEqual([]);
  });

  it('cambiada la cuenta antes de mandar la foto, no la manda', async () => {
    await conFotoPropia();
    jest.mocked(sendEnvelope).mockClear();

    const enCurso = publishAvatarIfOwn(G, 'A', 'dev_A');
    login('OTRA');
    await enCurso;

    expect(sendEnvelope).not.toHaveBeenCalled();
    expect(registroDeOtra()).toEqual([]);
  });
});

describe('T-343 · canal de contactos', () => {
  /** Z me deja su tarjeta en el buzón de contacto de A. */
  async function tarjetaDeZ(): Promise<string> {
    login('A');
    const secreto = ensureContactSecret()!;
    login('Z');
    expect(await announceContact(secreto, 'dev_Z')).toBe(true);
    login('A');
    return secreto;
  }

  it('drainContacts: la tarjeta pedida por una cuenta no entra en la otra', async () => {
    const secreto = await tarjetaDeZ();
    jest.mocked(fetchSince).mockImplementation(async () => {
      login('OTRA');
      return respuesta(mockMailbox) as any;
    });

    const r = await drainContacts(secreto, 'dev_A', 0);
    flushScopedWrites();

    expect(r.cursor).toBe(0);
    expect(enDisco('users', 'OTRA')).not.toContain('"Z"');
  });

  const resultado = { added: 1, joinedGroups: [], conflictedGroups: [], nombresDeDrop: {}, cursor: 9 };

  it('drainContactsNow: no escribe el cursor de una cuenta en la otra', async () => {
    login('A');
    const topicContactos = await deriveContactTopic(ensureContactSecret()!);
    jest.mocked(drainContacts).mockImplementationOnce(async () => { login('OTRA'); return resultado as any; });

    await drainContactsNow(async () => {});

    expect(readCursorDeContactos(topicContactos)).toBe(0);
  });

  it('el contacto recibido está en disco antes que el cursor', async () => {
    login('A');
    const topicContactos = await deriveContactTopic(ensureContactSecret()!);
    jest.mocked(drainContacts).mockImplementationOnce(async () => {
      useUserStore.getState().addOrUpdateUser({ ...user('Z'), createdAt: t0, updatedAt: t0, isDeleted: false });
      return resultado as any;
    });

    await drainContactsNow(async () => {});
    discardScopedWrites(); // el SO mata el proceso

    expect(readCursorDeContactos(topicContactos)).toBe(9);
    expect(enDisco('users', 'A')).toContain('"Z"');
  });
});

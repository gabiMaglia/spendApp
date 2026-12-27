/**
 * T-314 · Qué queda en el buzón después de borrar la cuenta, con el transporte
 * REAL contra un Supabase de memoria (misma semántica que el SQL: compactación
 * por ckey y `delete_my_envelopes` por prenda) y un segundo teléfono que tiene
 * la app cerrada mientras el primero borra.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites, discardScopedWrites, writeScoped } from '@/src/store/userScope';
import { recargarAlias } from '@/src/store/identityAlias';
import { ALIAS_BASE } from '@/src/store/accountLink';
import { saveContactInvite, savePendingContactClaim, savePendingJoin, removePendingJoin, ensureWrapKeypair, ensureIdentity } from '@/src/store/identityStore';
import { readJournal, writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { drainNow, cancelPendingPublishes, cancelPendingDrains } from '@/src/sync/motor/relayEngine';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { limpiarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { sendEnvelope } from '@/src/sync/adaptadores/supabase/relay';
import { deriveTopic, openEnvelope } from '@/src/sync/nucleo/envelopeCrypto';
import { verifyEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { toHex, utf8Bytes, fromHex } from '@/src/sync/nucleo/hexBytes';
import { digestOfJson } from '@/src/sync/nucleo/manifest';
import { deriveAvatarTopic } from '@/src/sync/adaptadores/hushsplit/avatarTopic';
import { createContactInvite, deriveContactInviteTopic } from '@/src/sync/contactos/contactInvite';
import { createInvite, deriveInviteTopic } from '@/src/sync/invitaciones/groupInvite';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { createStorage } from '@/src/utils/createStorage';
import { deleteAccount, resumePendingDeletion } from '../deleteAccount';
import { topicsPublicadosPor } from '@/src/sync/adaptadores/supabase/topicsPublicados';

type Fila = { seq: number; topic: string; payload: string; sender: string; ckey: string | null; compactable: boolean; proof: string | null };
let mockBuzon: Fila[] = [];
let mockSeq = 0;
/** Fallas y latencia de red, por RPC. */
let mockRed: (fn: string, args: any) => { message: string } | null = () => null;
let mockLatencia = 0;
/** Demora propia de un pedido, y gancho que corre justo antes de atenderlo. */
let mockDemora: (fn: string, args: any) => number | 'cuelga' = () => 0;
let mockAlPedir: (fn: string, args: any) => void = () => {};
let mockSesionCuelga = false;
const mockOrden: string[] = [];
/** La sesión del servidor que ve este proceso, y qué cuentas se borraron allá. */
let mockSesion: any = null;
let mockSesionError: { message: string } | null = null;
const mockCuentasBorradas: string[] = [];

function mockRpc(fn: string, a: any) {
  const run = async () => {
    mockAlPedir(fn, a);
    const demora = mockDemora(fn, a);
    if (demora === 'cuelga') await new Promise(() => {});
    else if (demora) await new Promise(r => setTimeout(r, demora));
    if (mockLatencia) await new Promise(r => setTimeout(r, mockLatencia));
    const error = mockRed(fn, a);
    if (error) return { data: null, error };
    if (fn === 'publish_envelope') {
      const fila: Fila = { seq: ++mockSeq, topic: a.p_topic, payload: a.p_payload, sender: a.p_sender, ckey: a.p_ckey, compactable: a.p_compactable, proof: a.p_owner_proof };
      if (fila.compactable) mockBuzon = mockBuzon.filter(f => !(f.compactable && f.topic === fila.topic && f.proof === fila.proof && f.ckey === fila.ckey));
      mockBuzon.push(fila);
      mockOrden.push(`publica:${fila.topic}`);
      return { data: [{ seq: fila.seq }], error: null };
    }
    if (fn === 'fetch_since') {
      return { data: mockBuzon.filter(f => f.topic === a.p_topic && f.seq > a.p_since && f.sender !== a.p_exclude_sender).map(f => ({ ...f, more: false })), error: null };
    }
    if (fn === 'delete_my_envelopes') {
      const proof = toHex(sha256(utf8Bytes(a.p_secret)));
      const antes = mockBuzon.length;
      mockBuzon = mockBuzon.filter(f => !(f.topic === a.p_topic && f.proof === proof));
      mockOrden.push(`purga:${a.p_topic}`);
      return { data: antes - mockBuzon.length, error: null };
    }
    if (fn === 'delete_my_account') {
      if (!mockSesion) return { data: null, error: { message: 'sin sesión' } };
      mockCuentasBorradas.push(mockSesion.user.id);
      mockOrden.push(`cuenta:${mockSesion.user.id}`);
      return { data: null, error: null };
    }
    return { data: null, error: null };
  };
  const builder = { abortSignal: () => builder, then: (ok: any, ko: any) => run().then(ok, ko) };
  return builder;
}
const mockCliente = {
  rpc: (fn: string, a: any) => mockRpc(fn, a),
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel: async () => {},
  auth: {
    getSession: async () => {
      if (mockSesionCuelga) await new Promise(() => {});
      return { data: { session: mockSesionError ? null : mockSesion }, error: mockSesionError };
    },
    signOut: async () => { mockSesion = null; return { error: null }; },
  },
};

jest.mock('@/src/sync/adaptadores/supabase/relayClient', () => ({
  ...jest.requireActual('@/src/sync/adaptadores/supabase/relayClient'),
  getRelayClient: () => mockCliente,
  isRelayConfigured: () => true,
}));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: jest.fn(async () => { mockSesion = null; }), signIntoDirectory: jest.fn(), currentDirectoryUser: jest.fn(async () => null) }));
jest.mock('@/src/services/push/iniciarPush', () => ({ darDeBajaPush: jest.fn(async () => {}) }));

const G = '11111111-1111-4111-8111-111111111111';
const E1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const E2 = 'bbbbbbbb-1111-4111-8111-111111111111';
const A = 'ana', B = 'beto';
const FOTO = 'data:image/jpeg;base64,QUFBQUFBQUE=';
const t0 = Date.now() - 100_000;

const user = (id: string, extra: any = {}) => ({ id, name: id, email: '', authProvider: 'guest', createdAt: t0, updatedAt: t0, isDeleted: false, ...extra }) as any;
const yoAna = user(A, { name: 'Ana Secreta', email: 'ana.secreta@x.com', avatar: FOTO });
const perfilDe = (uid: string) => (uid === A ? yoAna : user(uid));
let miembros = [A, B];
const group = () => ({ id: G, name: 'g', currency: 'USD', memberIds: [...miembros], miembros: Object.fromEntries(miembros.map(m => [m, { at: t0, estado: 'in' }])), createdById: A, createdAt: t0, updatedAt: t0, isDeleted: false }) as any;
const gasto = (id: string, conDeuda: boolean) => ({ id, groupId: G, description: id.slice(0, 4), amount: 100, currency: 'USD', paidById: A, splitMode: 'equal', splits: conDeuda ? [{ userId: A, amount: 50 }, { userId: B, amount: 50 }] : [{ userId: A, amount: 100 }], category: 'other', date: t0, createdAt: t0, createdById: A, updatedAt: t0, isDeleted: false }) as any;

// ── Dos teléfonos sobre un proceso: cambian device_id, prenda, firma y cursores ──
const gk = () => createSecureStorage('groupkeys');
const DEL_APARATO = ['device_id', 'identity_v1', 'owner_secret_v1', 'wrapkeys_v1'];
let aparatos: Record<string, Record<string, string>> = {};
let telActual = '';
function hydrateAll() {
  for (const s of [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useCommentStore, useRecurringStore, useGroupKeyStore]) (s.getState() as any).hydrate();
}
function login(uid: string | null) {
  flushScopedWrites();
  useAuthStore.setState({ currentUser: uid ? perfilDe(uid) : null });
  hydrateAll();
}
function telefono(dev: 'dA' | 'dB') {
  flushScopedWrites();
  const s = gk();
  const esDelAparato = (k: string) => DEL_APARATO.includes(k) || k.startsWith('cursor::');
  if (telActual !== dev) {
    const saco: Record<string, string> = {};
    for (const k of s.getAllKeys()) if (esDelAparato(k)) { saco[k] = s.getString(k)!; s.delete(k); }
    if (telActual) aparatos[telActual] = saco;
    for (const [k, v] of Object.entries(aparatos[dev] ?? {})) s.set(k, v);
    s.set('device_id', dev);
    telActual = dev;
  }
  login(dev === 'dA' ? A : B);
}

const invitado = (uid: string, appId?: string) => ({ user: { id: uid, is_anonymous: true, user_metadata: appId ? { app_id: appId } : {} } });

let clave: any;
function alta(dev: 'dA' | 'dB') {
  telefono(dev);
  if (dev === 'dA') mockSesion = invitado('srv-ana', A);
  const uid = dev === 'dA' ? A : B;
  gk().set(`data_v1::u:${uid}`, JSON.stringify([clave]));
  useGroupKeyStore.getState().hydrate();
  useGroupStore.getState().mergeGroups([group()]);
  useUserStore.getState().mergeUsers([yoAna, user(B)]);
  limpiarPendienteDeDrenaje(G);
  flushScopedWrites();
}
const publicar = async () => {
  cancelPendingPublishes();
  expect((await publishToGroup(G, A, 'dA')).ok).toBe(true);
};
const espera = (ms: number) => new Promise(r => setTimeout(r, ms));
const topicDelGrupo = () => deriveTopic(fromHex(clave.key), clave.epoch);
const planos = async (topic: string) => mockBuzon.filter(f => f.topic === topic).map(f => openEnvelope(fromHex(clave.key), verifyEnvelope(f.payload)!.sealed)!);
const verDeBeto = () => {
  const a = useUserStore.getState().users.find(u => u.id === A) as any;
  const g = useGroupStore.getState().groups.find(x => x.id === G) as any;
  return {
    nombre: a?.name, borrada: !!a?.deletedAt, foto: a?.avatar ?? null, email: a?.email ?? '',
    esMiembro: g.memberIds.includes(A),
    gastos: useExpenseStore.getState().expenses.map(e => e.id).sort(),
  };
};

/** Ana y Beto al día con E1; Ana carga E2, que Beto todavía no bajó. */
async function escenario(conDeuda: boolean) {
  alta('dB'); alta('dA');
  useExpenseStore.getState().mergeExpenses([gasto(E1, conDeuda)]);
  await publicar();
  telefono('dB'); await drainNow(G); flushScopedWrites();
  telefono('dA');
  useExpenseStore.getState().mergeExpenses([gasto(E2, conDeuda)]);
  await publicar();
}
const borrar = () => deleteAccount({ nombreAnonimo: 'Cuenta borrada', timeoutMs: 3000 });
async function betoAbreLaApp() {
  telefono('dB');
  await drainNow(G);
  return verDeBeto();
}

beforeEach(() => {
  mockBuzon = []; mockSeq = 0; mockRed = () => null; mockLatencia = 0; mockOrden.length = 0;
  aparatos = {}; telActual = '';
  miembros = [A, B];
  mockDemora = () => 0; mockAlPedir = () => {}; mockSesionCuelga = false;
  mockSesion = null; mockSesionError = null; mockCuentasBorradas.length = 0;
  for (const b of ['groups', 'expenses', 'payments', 'users', 'comments', 'recurring', 'groupkeys', 'auth', 'personal', 'notices', 'sbauth']) createSecureStorage(b as any).clearAll();
  createStorage('sync-relay-core').clearAll();
  clearJournal();
  useAuthStore.setState({ currentUser: null });
  hydrateAll();
  login('setup');
  useGroupKeyStore.getState().ensureKey(G);
  clave = useGroupKeyStore.getState().getKey(G);
  login(null);
});
afterEach(() => { cancelPendingPublishes(); cancelPendingDrains(); discardScopedWrites(); });

describe.each([['con deuda viva', true], ['saldado', false]] as const)('grupo %s', (_nombre, conDeuda) => {
  it('quien tenía la app cerrada ve «Cuenta borrada» sin nombre ni foto y recibe lo que le faltaba', async () => {
    await escenario(conDeuda);
    await borrar();
    const visto = await betoAbreLaApp();
    expect(visto).toMatchObject({ nombre: 'Cuenta borrada', borrada: true, foto: null, email: '', esMiembro: conDeuda });
    expect(visto.gastos).toEqual([E1, E2]);
  });

  it('en el topic queda un solo estado, sin nombre, email ni foto, y nada lo vuelve a llenar', async () => {
    await escenario(conDeuda);
    mockLatencia = 30;
    useGroupStore.getState().updateGroup(G, { name: 'g2' }); // publicación en debounce al borrar
    await borrar();
    await espera(2000);
    const topic = await topicDelGrupo();
    expect(mockBuzon.filter(f => f.topic === topic)).toHaveLength(1);
    const [plano] = await planos(topic);
    expect(plano).not.toContain('Ana Secreta');
    expect(plano).not.toContain('ana.secreta');
    expect(plano).not.toContain('data:image');
    expect(mockOrden.lastIndexOf(`purga:${topic}`)).toBeLessThan(mockOrden.lastIndexOf(`publica:${topic}`));
    expect(readJournal()).toBeNull();
  });
});

it('un envío que ya estaba en vuelo no queda en el buzón', async () => {
  await escenario(true);
  mockLatencia = 60;
  const enVuelo = publishToGroup(G, A, 'dA');
  useExpenseStore.getState().mergeExpenses([gasto('cccccccc-1111-4111-8111-111111111111', true)]);
  const otro = sendEnvelope(await topicDelGrupo(), 'sobre-en-vuelo', 'dA');
  await borrar();
  await Promise.allSettled([enVuelo, otro]);
  await espera(500);
  const delGrupo = await topicDelGrupo();
  expect(mockBuzon.filter(f => f.topic === delGrupo)).toHaveLength(1);
  expect(mockBuzon.map(f => f.payload)).not.toContain('sobre-en-vuelo');
});

it('un grupo grande sale partido en sobres que entran en el buzón, y llega entero', async () => {
  alta('dB'); alta('dA');
  const muchos = Array.from({ length: 900 }, (_, i) => ({ ...gasto(E1, true), id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, description: 'x'.repeat(400) }));
  useExpenseStore.getState().mergeExpenses(muchos);
  await borrar();
  const delGrupo = await topicDelGrupo();
  const sobres = mockBuzon.filter(f => f.topic === delGrupo);
  expect(sobres.length).toBeGreaterThan(1);
  for (const f of sobres) expect(f.payload.length).toBeLessThan(1_048_576);
  const visto = await betoAbreLaApp();
  expect(visto.gastos).toHaveLength(900);
  expect(visto.nombre).toBe('Cuenta borrada');
}, 60_000);

describe('cortes entre la purga y el estado final', () => {
  it('si la publicación falla, el arranque siguiente purga y publica; repetirlo no duplica', async () => {
    await escenario(true);
    let sinRed = true;
    mockRed = (fn) => (sinRed && fn === 'publish_envelope' ? { message: 'Network request failed' } : null);
    const r = await borrar();
    expect(r.topicsPendientes).toBeGreaterThan(0);
    expect(r.prendaDestruida).toBe(false);

    await resumePendingDeletion(); // sigue sin red
    expect(readJournal()).not.toBeNull();

    sinRed = false;
    await resumePendingDeletion();
    await resumePendingDeletion();
    const delGrupo = await topicDelGrupo();
    expect(mockBuzon.filter(f => f.topic === delGrupo)).toHaveLength(1);
    expect(readJournal()).toBeNull();
    expect((await betoAbreLaApp()).nombre).toBe('Cuenta borrada');
  });

  it('el diario no guarda nombre, email ni foto en claro', async () => {
    await escenario(true);
    mockRed = (fn) => (fn === 'publish_envelope' ? { message: 'Network request failed' } : null);
    await borrar();
    const crudo = JSON.stringify(readJournal());
    for (const dato of ['Ana Secreta', 'ana.secreta', 'data:image']) expect(crudo).not.toContain(dato);
  });

  it('si la purga falla no se publica el estado final, y el estado viejo sigue ahí', async () => {
    await escenario(true);
    const antes = [...mockBuzon];
    mockRed = (fn) => (fn === 'delete_my_envelopes' ? { message: 'Network request failed' } : null);
    await borrar();
    // Sólo se agrega la prueba de envío (T-395): datos, sin el aviso.
    expect(mockBuzon.slice(0, antes.length)).toEqual(antes);
    expect(mockBuzon).toHaveLength(antes.length + 1);
    expect((await planos(await topicDelGrupo())).join()).not.toContain('Cuenta borrada');
  });
});

it('se purgan invitaciones de contacto, ingresos ya completados o vencidos y la foto propia', async () => {
  alta('dA');
  await publicar(); // publica la foto en su topic
  const fotoTopic = await deriveAvatarTopic(fromHex(clave.key), A, await digestOfJson(FOTO));
  expect(mockBuzon.some(f => f.topic === fotoTopic)).toBe(true);

  const enviada = createContactInvite('Ana', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  saveContactInvite(enviada);
  const reclamada = createContactInvite('Otro', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  savePendingContactClaim(reclamada);
  const completada = createInvite(G, 'g', ensureIdentity().publicKey);
  savePendingJoin(completada);
  const vencida = createInvite(G, 'g', ensureIdentity().publicKey);
  savePendingJoin({ ...vencida, expiresAt: Date.now() - 1000 });

  const topics = [
    await deriveContactInviteTopic(enviada.token),
    await deriveContactInviteTopic(reclamada.token),
    await deriveInviteTopic(completada.token),
    await deriveInviteTopic(vencida.token),
  ];
  for (const t of topics) expect((await sendEnvelope(t, 'x', 'dA')).ok).toBe(true);
  removePendingJoin(completada.token); // ingreso completado: el token ya no está

  await borrar();

  for (const t of [...topics, fotoTopic]) expect(mockBuzon.filter(f => f.topic === t)).toHaveLength(0);
});

const SIN_RED = { message: 'Network request failed' };
const SIETE_DIAS = 7 * 24 * 60 * 60 * 1000;
const sinPublicar = () => { mockRed = (fn) => (fn === 'publish_envelope' ? SIN_RED : null); };
const envejecer = () => writeJournal({ ...readJournal()!, startedAt: Date.now() - SIETE_DIAS - 1000 });

/** Borra con la publicación caída: el diario queda pendiente. */
async function borrarAMedias() {
  await escenario(true);
  sinPublicar();
  const r = await borrar();
  mockRed = () => null;
  mockOrden.length = 0;
  return r;
}

describe('la cuenta del servidor va al final', () => {
  it('con algo sin publicar no se borra, y la sesión sigue sin que nadie figure logueado', async () => {
    const r = await borrarAMedias();
    expect(r.pendiente).toBe(true);
    expect(mockCuentasBorradas).toEqual([]);
    expect(mockSesion?.user.id).toBe('srv-ana');
    expect(useAuthStore.getState().currentUser).toBeNull();
    expect(readJournal()?.cuentaEnServidor).toBe('pendiente');
  });

  it('el reintento publica y recién ahí borra la cuenta', async () => {
    await borrarAMedias();
    await resumePendingDeletion();
    const delGrupo = await topicDelGrupo();
    expect(mockCuentasBorradas).toEqual(['srv-ana']);
    expect(mockOrden.indexOf(`publica:${delGrupo}`)).toBeGreaterThanOrEqual(0);
    expect(mockOrden.indexOf('cuenta:srv-ana')).toBeGreaterThan(mockOrden.lastIndexOf(`publica:${delGrupo}`));
    expect(mockSesion).toBeNull();
    expect(readJournal()).toBeNull();
  });

  it('tras siete días fallando con red se borra igual, aunque no se haya podido publicar', async () => {
    await borrarAMedias();
    sinPublicar();
    writeJournal({ ...readJournal()!, diasConFalla: [1, 2, 3, 4, 5, 6] });
    await resumePendingDeletion();
    expect(mockCuentasBorradas).toEqual(['srv-ana']);
    expect(readJournal()).toBeNull();
  });
});

describe('reanudar sólo con la sesión de quien pidió el borrado', () => {
  const nadaSeToco = () => {
    expect(mockCuentasBorradas).toEqual([]);
    expect(mockOrden).toEqual([]);
    expect(readJournal()?.cuentaEnServidor).toBe('pendiente');
  };

  it.each([
    ['con otra sesión en el servidor', () => { mockSesion = invitado('srv-beto', B); }],
    ['sin sesión', () => { mockSesion = null; }],
    ['sin poder saber de quién es la sesión', () => { mockSesionError = SIN_RED; }],
    ['con otra cuenta activa en la app', () => { useAuthStore.setState({ currentUser: user(B) }); }],
  ])('%s no se purga, no se publica ni se borra', async (_n, preparar) => {
    await borrarAMedias();
    preparar();
    await resumePendingDeletion();
    nadaSeToco();
  });

  it('pasados los 7 días con una sesión ajena se abandona sin tocarla', async () => {
    await borrarAMedias();
    mockSesion = invitado('srv-beto', B);
    envejecer();
    await resumePendingDeletion();
    expect(mockCuentasBorradas).toEqual([]);
    expect(mockOrden).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it('si la misma cuenta vuelve a entrar, el borrado pendiente se cancela y no se le toca nada', async () => {
    await borrarAMedias();
    useAuthStore.setState({ currentUser: yoAna });
    hydrateAll();
    useGroupStore.getState().mergeGroups([group()]);
    flushScopedWrites();
    await resumePendingDeletion();
    hydrateAll();
    expect(useGroupStore.getState().groups).toHaveLength(1);
    expect(mockCuentasBorradas).toEqual([]);
    expect(mockOrden).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  describe('diarios de 1.0.9, sin el uid del servidor', () => {
    const viejo = () => writeJournal({ accountId: A, pendientes: ['t1'], purgados: 0, ultimaCuenta: false, startedAt: Date.now(), cuentaEnServidor: 'pendiente' });

    it.each([
      ['anónima de otra cuenta', invitado('srv-x', B)],
      ['anónima sin app_id', invitado('srv-x')],
    ])('sesión %s: no borra a ciegas', async (_n, sesion) => {
      viejo();
      mockSesion = sesion;
      await resumePendingDeletion();
      nadaSeToco();
    });

    it('sesión anónima con su app_id: se completa', async () => {
      viejo();
      mockSesion = invitado('srv-ana', A);
      await resumePendingDeletion();
      expect(mockCuentasBorradas).toEqual(['srv-ana']);
      expect(readJournal()).toBeNull();
    });

    it('cuenta de Google: la prueba es el marcador de dueño de la sesión', async () => {
      viejo();
      mockSesion = { user: { id: 'srv-g', is_anonymous: false, user_metadata: {} } };
      await resumePendingDeletion();
      expect(mockCuentasBorradas).toEqual([]);
      createSecureStorage('sbauth').set('cuenta_dueno_de_sesion', JSON.stringify({ cuenta: A, sesion: 'srv-g' }));
      await resumePendingDeletion();
      expect(mockCuentasBorradas).toEqual(['srv-g']);
    });
  });
});

it('si entra alguien mientras la purga sigue de fondo, se corta antes del topic siguiente', async () => {
  await escenario(true);
  mockOrden.length = 0;
  mockLatencia = 200;
  await deleteAccount({ nombreAnonimo: 'Cuenta borrada', timeoutMs: 50 });
  useAuthStore.setState({ currentUser: user(B) });
  await espera(1500);
  expect(mockOrden).not.toContain(`purga:${await topicDelGrupo()}`);
  expect(readJournal()?.pendientes).toContain(await topicDelGrupo());
});

it('con cuentas enlazadas, el nombre de la identidad vieja tampoco queda', async () => {
  const VIEJA = 'ana-invitada';
  miembros = [VIEJA, B];
  const viejo = user(VIEJA, { name: 'Ana Invitada', email: 'vieja@x.com', avatar: FOTO });
  alta('dB'); useUserStore.getState().mergeUsers([viejo]); flushScopedWrites();
  alta('dA'); useUserStore.getState().mergeUsers([viejo]);
  writeScoped(createSecureStorage('auth'), ALIAS_BASE, JSON.stringify([VIEJA]));
  recargarAlias();
  useExpenseStore.getState().mergeExpenses([{ ...gasto(E1, true), paidById: VIEJA, createdById: VIEJA, splits: [{ userId: VIEJA, amount: 50 }, { userId: B, amount: 50 }] }]);
  await publicar();
  telefono('dB'); await drainNow(G); flushScopedWrites();
  expect(useUserStore.getState().users.find(u => u.id === VIEJA)?.name).toBe('Ana Invitada');

  telefono('dA'); recargarAlias();
  await borrar();
  await betoAbreLaApp();

  const visto = useUserStore.getState().users.find(u => u.id === VIEJA) as any;
  expect(visto).toMatchObject({ name: 'Cuenta borrada', avatar: null, email: '' });
  expect(visto.deletedAt).toBeTruthy();
  for (const plano of await planos(await topicDelGrupo())) {
    for (const dato of ['Ana Invitada', 'vieja@x.com', 'data:image']) expect(plano).not.toContain(dato);
  }
});

/** Todo lo que quedaría en disco si la app muriera en este instante. */
const BUCKETS = ['groups', 'expenses', 'payments', 'users', 'comments', 'recurring', 'groupkeys', 'auth', 'personal', 'notices', 'sbauth'];
function foto() {
  flushScopedWrites();
  const disco = BUCKETS.map(b => {
    const s = createSecureStorage(b as any);
    return [b, s.getAllKeys().map(k => [k, s.getString(k)!] as const)] as const;
  });
  const usuario = useAuthStore.getState().currentUser;
  return { disco, usuario, buzon: mockBuzon.slice(), sesion: mockSesion, borradas: mockCuentasBorradas.slice() };
}
function revivir(f: ReturnType<typeof foto>) {
  discardScopedWrites();
  for (const [b, claves] of f.disco) {
    const s = createSecureStorage(b as any);
    s.clearAll();
    for (const [k, v] of claves) s.set(k, v);
  }
  mockBuzon = f.buzon; mockSesion = f.sesion;
  mockCuentasBorradas.length = 0; mockCuentasBorradas.push(...f.borradas);
  useAuthStore.setState({ currentUser: f.usuario });
  recargarAlias();
  hydrateAll();
}

describe('B-1 · morir en cualquier paso deja un borrado que se retoma', () => {
  /** Corta en el primer pedido `fn`. */
  const enPedido = (nombre: string) => (tomar: () => void) => {
    mockAlPedir = (fn) => { if (fn === nombre) tomar(); };
    return () => { mockAlPedir = () => {}; };
  };
  const antesDeSalirDelGrupo = (tomar: () => void) => {
    const real = useGroupStore.getState().leaveGroup;
    useGroupStore.setState({ leaveGroup: (...a) => { tomar(); real(...a); } });
    return () => useGroupStore.setState({ leaveGroup: real });
  };
  const alAnonimizar = (cuando: 'antes' | 'despues') => (tomar: () => void) => {
    const real = useAuthStore.getState().setUser;
    useAuthStore.setState({ setUser: (u) => {
      if (cuando === 'antes') tomar();
      real(u);
      if (cuando === 'despues') tomar();
    } });
    return () => useAuthStore.setState({ setUser: real });
  };

  it.each([
    ['antes de salir de los grupos', antesDeSalirDelGrupo],
    ['antes de anonimizar', alAnonimizar('antes')],
    ['recién anonimizado', alAnonimizar('despues')],
    ['al empezar a purgar', enPedido('delete_my_envelopes')],
    ['purgado y sin publicar', enPedido('publish_envelope')],
    ['antes de borrar la cuenta', enPedido('delete_my_account')],
  ])('%s', async (_n, enganchar) => {
    await escenario(false);
    let muerte: ReturnType<typeof foto> | undefined;
    const soltar = enganchar(() => { muerte ??= foto(); });
    await borrar();
    soltar();
    expect(muerte).toBeDefined();
    revivir(muerte!);

    await resumePendingDeletion();
    await resumePendingDeletion();

    expect(readJournal()).toBeNull();
    expect(mockCuentasBorradas).toEqual(['srv-ana']);
    expect(useAuthStore.getState().currentUser).toBeNull();
    expect(await betoAbreLaApp()).toMatchObject({ nombre: 'Cuenta borrada', foto: null, esMiembro: false, gastos: [E1, E2] });
  });

  it('sin poder leer la sesión, el diario ya está escrito antes de tocar nada', async () => {
    await escenario(false);
    mockSesionCuelga = true;
    let alSalir: unknown = 'no-salio';
    const soltar = antesDeSalirDelGrupo(() => { alSalir = readJournal()?.accountId ?? null; });
    const desde = Date.now();
    await deleteAccount({ nombreAnonimo: 'Cuenta borrada' });
    soltar();
    expect(alSalir).toBe(A);
    expect(Date.now() - desde).toBeLessThan(12_000);
  }, 60_000);
});

/** El diario que deja 1.0.9 al borrar sin red: sin uid, sin `salio`, sin `preparado`. */
const diarioDe109 = (extra: object = {}) => writeJournal({ accountId: A, pendientes: ['t1', 't2'], purgados: 0, ultimaCuenta: false, startedAt: Date.now(), cuentaEnServidor: 'pendiente', ...extra });
const entraDeNuevo = () => { useAuthStore.getState().setUser(yoAna); hydrateAll(); useGroupStore.getState().mergeGroups([group()]); flushScopedWrites(); };
const sigueAdentro = () => {
  hydrateAll();
  expect(useAuthStore.getState().currentUser?.id).toBe(A);
  expect(useGroupStore.getState().groups).toHaveLength(1);
  expect(mockCuentasBorradas).toEqual([]);
};

describe('B-2 · diario sin `salio`: no se le toca nada a quien volvió a entrar', () => {
  beforeEach(async () => { await escenario(true); useAuthStore.getState().signOut({ conservarSesionDelBuzon: true }); mockSesion = invitado('srv-ana', A); mockOrden.length = 0; });

  it('quien entró antes del reintento: se cancela y se avisa', async () => {
    diarioDe109();
    entraDeNuevo();
    const r = await resumePendingDeletion();
    expect(r?.aviso).toBe('cancelado');
    sigueAdentro();
    expect(mockOrden).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it('quien entra mientras el reintento está en la red: ni se le cierra la sesión ni se borra la cuenta', async () => {
    diarioDe109();
    mockLatencia = 150;
    const corrida = resumePendingDeletion();
    await espera(50);
    entraDeNuevo();
    await corrida;
    sigueAdentro();
    expect((await resumePendingDeletion())?.aviso).toBe('cancelado');
  });

  it('el perfil que dejó el borrado a medias (ya anonimizado) sí se termina', async () => {
    diarioDe109({ pendientes: [] });
    useAuthStore.getState().setUser({ ...yoAna, name: 'Cuenta borrada', deletedAt: t0 });
    await resumePendingDeletion();
    expect(useAuthStore.getState().currentUser).toBeNull();
    expect(mockCuentasBorradas).toEqual(['srv-ana']);
  });
});

describe('B-3 · sin sesión no hay cómo borrar la cuenta, y se dice', () => {
  it('pasado el plazo se abandona con aviso, no en silencio', async () => {
    await borrarAMedias();
    mockSesion = null;
    envejecer();
    expect((await resumePendingDeletion())?.aviso).toBe('abandonado');
    expect(mockCuentasBorradas).toEqual([]);
    expect(readJournal()).toBeNull();
  });
});

describe('cortes de fondo', () => {
  it('la purga de fondo no resucita un diario cancelado', async () => {
    await escenario(true);
    mockLatencia = 200;
    await deleteAccount({ nombreAnonimo: 'Cuenta borrada', timeoutMs: 50 });
    clearJournal(); // cancelado con la purga todavía en vuelo
    await espera(1500);
    expect(readJournal()).toBeNull();
  });

  it('si la sesión cambia después de purgar, el estado final no sale con la ajena', async () => {
    await borrarAMedias();
    mockAlPedir = (fn) => { if (fn === 'delete_my_envelopes') mockSesion = invitado('srv-beto', B); };
    await resumePendingDeletion();
    // Lo de antes de la purga es la prueba de envío (T-395), con la sesión propia.
    const purga = mockOrden.findIndex(o => o.startsWith('purga:'));
    expect(purga).toBeGreaterThanOrEqual(0);
    expect(mockOrden.slice(purga).filter(o => o.startsWith('publica:'))).toEqual([]);
    expect(mockCuentasBorradas).toEqual([]);
  });

  it('el último aviso no queda anotado a nombre de nadie: borrar otra cuenta no se lo lleva', async () => {
    await escenario(true);
    await borrar();
    expect(topicsPublicadosPor(() => false)).not.toContain(await topicDelGrupo());
  });

  it('lo que ya iba en camino y aterriza tarde se purga igual', async () => {
    await escenario(true);
    mockDemora = (fn, a) => (fn === 'publish_envelope' && a.p_payload === 'sobre-lento' ? 400 : 0);
    const lento = sendEnvelope(await topicDelGrupo(), 'sobre-lento', 'dA');
    await borrar();
    await lento;
    expect(mockBuzon.map(f => f.payload)).not.toContain('sobre-lento');
  });

  it('mientras se reanuda con la cuenta todavía activa, nada más entra al buzón', async () => {
    await borrarAMedias();
    useAuthStore.getState().setUser({ ...yoAna, name: 'Cuenta borrada', deletedAt: t0 });
    writeJournal({ ...readJournal()!, salio: false });
    mockLatencia = 150;
    const corrida = resumePendingDeletion();
    await espera(50);
    expect((await sendEnvelope(await topicDelGrupo(), 'intruso', 'dA')).ok).toBe(false);
    await corrida;
  });

  it('con la cuota agotada no se purga lo que no se puede reponer, ni se sigue', async () => {
    await escenario(true);
    mockRed = (fn) => (fn === 'publish_envelope' ? { message: 'relay_quota_exceeded' } : null);
    await borrar();
    const delGrupo = await topicDelGrupo();
    writeJournal({ ...readJournal()!, pendientes: [delGrupo, 'otro'] });
    mockOrden.length = 0;
    await resumePendingDeletion();
    expect(mockOrden).toEqual([]);
  });

  it('un reintento que dispara durante el borrado no hace nada', async () => {
    await escenario(true);
    mockLatencia = 150;
    const corrida = borrar();
    await espera(40);
    expect(await resumePendingDeletion()).toBeNull();
    expect((await sendEnvelope(await topicDelGrupo(), 'intruso', 'dA')).ok).toBe(false);
    await corrida;
    expect(mockCuentasBorradas).toEqual(['srv-ana']);
  });

  it('un pedido colgado no deja la compuerta cerrada ni el reintento trabado', async () => {
    await borrarAMedias();
    useAuthStore.getState().setUser({ ...yoAna, name: 'Cuenta borrada', deletedAt: t0 });
    writeJournal({ ...readJournal()!, salio: false });
    mockDemora = (fn) => (fn === 'delete_my_envelopes' ? 'cuelga' : 0);
    await resumePendingDeletion({ timeoutMs: 200 });
    mockDemora = () => 0;
    expect((await sendEnvelope('otro-topic', 'x', 'dA')).ok).toBe(true);
  }, 20_000);
});

it('invitado anterior a T-238 (sesión sin app_id) que borra sin red: igual termina', async () => {
  await escenario(true);
  const vieja = invitado('srv-ana');
  createSecureStorage('sbauth').set('sb-x-auth-token', JSON.stringify({ access_token: 't', ...vieja }));
  mockSesion = vieja;
  mockSesionError = SIN_RED;
  mockRed = () => SIN_RED;
  await borrar();
  mockSesionError = null; mockRed = () => null;
  await resumePendingDeletion();
  expect(mockCuentasBorradas).toEqual(['srv-ana']);
  expect(readJournal()).toBeNull();
}, 30_000);

it('cuenta enlazada que figura sólo con su id viejo en un grupo saldado: sale del grupo', async () => {
  const VIEJA = 'ana-invitada';
  miembros = [VIEJA, B];
  alta('dB'); alta('dA');
  writeScoped(createSecureStorage('auth'), ALIAS_BASE, JSON.stringify([VIEJA]));
  recargarAlias();
  await publicar();
  telefono('dB'); await drainNow(G); flushScopedWrites();
  telefono('dA'); recargarAlias();
  await borrar();
  await betoAbreLaApp();
  const g = useGroupStore.getState().groups.find(x => x.id === G) as any;
  expect(g.memberIds).not.toContain(VIEJA);
  expect(g.miembros[VIEJA].estado).toBe('out');
});

describe('sin sesión del buzón, lo que sólo pide la prenda se purga igual', () => {
  /** Una invitación de contacto publicada: no hay nada que reponer en ese topic. */
  async function conInvitacion() {
    await escenario(true);
    const enviada = createContactInvite('Ana', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
    saveContactInvite(enviada);
    const topic = await deriveContactInviteTopic(enviada.token);
    expect((await sendEnvelope(topic, 'tarjeta', 'dA')).ok).toBe(true);
    const delGrupo = await topicDelGrupo();
    return { topic, delGrupo, antesDelGrupo: mockBuzon.filter(f => f.topic === delGrupo).length };
  }
  const en = (t: string) => mockBuzon.filter(f => f.topic === t).length;

  it('al borrar: la invitación se va; el topic del grupo, que hay que reponer, no se toca', async () => {
    const { topic, delGrupo, antesDelGrupo } = await conInvitacion();
    mockSesion = null;
    await borrar();
    expect(en(topic)).toBe(0);
    expect(en(delGrupo)).toBe(antesDelGrupo);
    expect(readJournal()?.pendientes).toEqual([delGrupo]);
    expect(mockCuentasBorradas).toEqual([]);
  });

  it('al reanudar, con una sesión que no es la suya: igual', async () => {
    const { topic, delGrupo, antesDelGrupo } = await conInvitacion();
    mockRed = () => SIN_RED;
    await borrar();
    mockRed = () => null;
    mockSesion = invitado('srv-beto', B);
    await resumePendingDeletion();
    expect(en(topic)).toBe(0);
    expect(en(delGrupo)).toBe(antesDelGrupo);
  });

  it('a quien volvió a entrar no se le purga nada', async () => {
    const { topic } = await conInvitacion();
    mockRed = () => SIN_RED;
    await borrar();
    mockRed = () => null;
    mockSesion = null;
    useAuthStore.getState().setUser(yoAna);
    await resumePendingDeletion();
    expect(en(topic)).toBe(1);
    expect(readJournal()).toBeNull();
  });

  it('cancelado con la purga de fondo en marcha: no sigue, aunque después vuelva a salir', async () => {
    const { topic } = await conInvitacion();
    mockSesion = null;
    mockDemora = (fn) => (fn === 'delete_my_envelopes' ? 300 : 0);
    mockOrden.length = 0;
    await deleteAccount({ nombreAnonimo: 'Cuenta borrada', timeoutMs: 30 });
    useAuthStore.getState().setUser(yoAna);
    expect((await resumePendingDeletion())?.aviso).toBe('cancelado');
    useAuthStore.setState({ currentUser: null });
    await espera(2000);
    expect(mockOrden.filter(o => o.startsWith('purga:')).length).toBeLessThanOrEqual(1);
    expect(readJournal()).toBeNull();
  });

  it('invitado que nunca tuvo sesión: pasado el plazo se cierra sin hablarle de una sesión perdida', async () => {
    await escenario(true);
    mockSesion = null;
    useAuthStore.setState({ currentUser: { ...yoAna, authProvider: 'guest' } });
    await borrar();
    envejecer();
    const r = await resumePendingDeletion();
    expect(r?.aviso).toBeUndefined();
    expect(readJournal()).toBeNull();
  });
});

it('con otra persona adentro no se purga ni lo que sólo pide la prenda', async () => {
  await escenario(true);
  const enviada = createContactInvite('Ana', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  saveContactInvite(enviada);
  const topic = await deriveContactInviteTopic(enviada.token);
  expect((await sendEnvelope(topic, 'tarjeta', 'dA')).ok).toBe(true);
  mockRed = () => SIN_RED;
  await borrar();
  mockRed = () => null;
  expect(readJournal()?.pendientes).toContain(topic);
  useAuthStore.setState({ currentUser: user(B) });
  mockOrden.length = 0;

  await resumePendingDeletion();

  expect(mockOrden).toEqual([]);
  expect(mockBuzon.filter(f => f.topic === topic)).toHaveLength(1);
});

/**
 * T-395 (SYN-F5): borrar mi cuenta nunca le saca a un grupo un gasto que los
 * demás no leyeron, aunque se corte, se cancele o venza el plazo.
 */
import {
  M, ID, G, en, abrir, parar, gasto, gastos, grupo, usuario, esperarCola, publicar, grupoConGastoSinLeer,
  contactos, sumarPorContacto, cambiarCuenta,
} from '@/src/test-utils/tresTelefonos';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { conAlta } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { liberarScope } from '@/src/store/userScope';
import { deleteAccount, resumePendingDeletion } from '@/src/services/deleteAccount';
import { hayEstadoPorReponer, anotarPorReponer } from '@/src/store/estadoPorReponer';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import * as adaptador from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import { marcarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relayClient', () => ({
  ...jest.requireActual('@/src/sync/adaptadores/supabase/relayClient'),
  isRelayConfigured: () => true, getRelayClient: () => null,
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => require('@/src/test-utils/buzonFalso').relayFalso);
jest.mock('@/src/sync/sesion/directoryAuth', () => ({
  ...jest.requireActual('@/src/sync/sesion/directoryAuth'), signOutOfDirectory: jest.fn(async () => {}),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({
  ...jest.requireActual('@/src/services/push/iniciarPush'), darDeBajaPush: jest.fn(async () => {}),
}));
jest.mock('@/src/sync/sesion/relaySession', () => ({
  ensureRelaySession: jest.fn(async () => 'identity'), haySesionEnCurso: () => false,
  reabrirSesionAnonima: jest.fn(), bindAuthRefreshToAppState: () => () => {}, haySesionAnonimaValida: async () => true,
}));
jest.mock('@/src/services/notifications', () =>
  new Proxy({ __esModule: true }, { get: (t: Record<string | symbol, unknown>, k) => (k in t ? t[k] : jest.fn(async () => {})) }));
jest.mock('@/src/sync/motor/relayQueue', () => ({
  encolar: (t: { ejecutar: () => Promise<unknown> }) => { require('@/src/test-utils/tresTelefonos').trabajos.push(t.ejecutar()); },
  vaciarCola: () => {},
}));

const NOMBRE = 'Ana Secreta';
const DIA = 86_400_000;
const ahoraReal = Date.now;
let adelanto = 0;
let sinLeer = '';
let topic = '';

beforeEach(async () => {
  adelanto = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + adelanto);
  ({ desc: sinLeer, topic } = await grupoConGastoSinLeer(NOMBRE));
});
afterEach(() => { parar(); jest.restoreAllMocks(); });

const borrar = () => { en('A'); return deleteAccount({ nombreAnonimo: 'Borrada', timeoutMs: 2000 }); };

async function reanudar() {
  const r = await resumePendingDeletion();
  await esperarCola();
  return r;
}

function vuelveLaRed() { M.falla = null; M.cortarAlPurgar = false; }

async function losDemasAbren() {
  vuelveLaRed();
  for (const x of ['B', 'C', 'B'] as const) { en(x); await abrir(); }
}

function visto(x: 'B' | 'C') {
  en(x);
  return {
    gastos: gastos(),
    nombreDeA: useUserStore.getState().getUserById(ID.A)?.name,
    estaA: grupo()!.memberIds.includes(ID.A),
  };
}

function entra(x: 'A' | 'D') {
  en('A');
  liberarScope(ID[x]);
  useAuthStore.setState({ currentUser: usuario(ID[x], x === 'A' ? NOMBRE : ID[x]) });
}

describe.each([
  ['no se puede enviar (cuota)', () => { M.falla = 'rate_limited'; }],
  ['no hay red para enviar', () => { M.falla = 'network'; }],
  ['la red se corta justo después de purgar', () => { M.cortarAlPurgar = true; }],
])('%s', (_caso, romper) => {
  it('la misma cuenta vuelve a entrar: los demás reciben el gasto y A conserva su nombre', async () => {
    romper();
    await borrar();
    vuelveLaRed();
    entra('A');
    expect((await reanudar())?.aviso).toBe('cancelado');
    await reanudar();
    await losDemasAbren();

    for (const x of ['B', 'C'] as const) {
      expect(visto(x)).toEqual({ gastos: [sinLeer], nombreDeA: NOMBRE, estaA: true });
    }
    expect(hayEstadoPorReponer()).toBe(false);
  });

  it('entra otra cuenta y vence el plazo: llegan el gasto y «Cuenta borrada»', async () => {
    romper();
    await borrar();
    vuelveLaRed();
    entra('D');
    adelanto += 8 * DIA;
    await reanudar();
    await reanudar();
    await losDemasAbren();

    for (const x of ['B', 'C'] as const) {
      expect(visto(x)).toMatchObject({ gastos: [sinLeer], nombreDeA: 'Borrada' });
    }
    expect(hayEstadoPorReponer()).toBe(false);
  });
});

it.each(['network', 'rate_limited'] as const)('sin poder enviar (%s) no se purga: el gasto sigue en el buzón', async motivo => {
  const enElTopic = () => M.box.filter(e => e.topic === topic).map(e => e.seq);
  const antes = enElTopic();
  M.falla = motivo;
  await borrar();
  expect(antes.length).toBeGreaterThan(0);
  expect(enElTopic()).toEqual(antes);
});

it('vuelve a entrar después de un abandono: recibe el grupo el gasto, sin «Cuenta borrada»', async () => {
  M.cortarAlPurgar = true;
  await borrar();
  vuelveLaRed();
  en('A'); useAuthStore.setState({ currentUser: null });
  await reintentaSieteDias();
  expect(hayEstadoPorReponer()).toBe(true);

  vuelveLaRed();
  entra('A');
  await reanudar();
  await losDemasAbren();
  expect(visto('B')).toMatchObject({ gastos: [sinLeer], nombreDeA: NOMBRE });
});

it('con la cuota agotada al reponer se corta: no se prueba con los demás', async () => {
  const antes = M.intentos;
  for (const t of ['uno', 'dos']) {
    anotarPorReponer({ accountId: ID.A, topic: t, emisor: 'dA', sobres: ['s'], desde: Date.now() });
  }
  M.falla = 'rate_limited';
  await reanudar();
  expect(M.intentos - antes).toBe(1);
});

it('vence sin nadie adentro: lo repone la próxima cuenta que entre', async () => {
  M.cortarAlPurgar = true;
  await borrar();
  vuelveLaRed();
  en('A'); useAuthStore.setState({ currentUser: null });
  await reintentaSieteDias();
  expect(hayEstadoPorReponer()).toBe(true);

  vuelveLaRed();
  entra('D');
  await reanudar();
  await losDemasAbren();
  expect(visto('B').gastos).toEqual([sinLeer]);
});

it('lo que se guarda para reponer no lleva nombre legible', async () => {
  M.cortarAlPurgar = true;
  await borrar();
  vuelveLaRed();
  entra('A');
  M.falla = 'network';
  await reanudar();
  const auth = createSecureStorage('auth');
  const guardado = auth.getAllKeys().filter(k => k.startsWith('acct::')).map(k => auth.getString(k)).join();
  expect(hayEstadoPorReponer()).toBe(true);
  expect(guardado).not.toContain(NOMBRE);
});

it('quien volvió y recibe de nuevo la clave publica en el grupo ya purgado', async () => {
  en('A');
  const claves = useGroupKeyStore.getState().keys;
  M.cortarAlPurgar = true;
  await borrar();
  vuelveLaRed();
  entra('A');
  await reanudar();
  await reanudar();
  await losDemasAbren();

  en('A');
  useGroupKeyStore.getState().adoptKeys(claves);
  marcarPendienteDeDrenaje(G);
  await abrir();
  expect(gastos()).toEqual([sinLeer]);
  const nuevo = gasto();
  await publicar();
  await losDemasAbren();
  expect(visto('C').gastos).toEqual([sinLeer, nuevo].sort());
});

it('sin fallos: llegan el gasto y el aviso, y no queda nada por reponer', async () => {
  const r = await borrar();
  expect(r.pendiente).toBe(false);
  await losDemasAbren();
  expect(visto('B')).toMatchObject({ gastos: [sinLeer], nombreDeA: 'Borrada' });
  expect(hayEstadoPorReponer()).toBe(false);
});

const delGrupo = () => M.box.filter(e => e.topic === topic && e.sender === 'dev_' + ID.A);

/** Con red, el servidor no acepta envíos en siete días distintos. */
async function reintentaSieteDias() {
  M.falla = 'rechazo';
  let r = null;
  for (let i = 0; i < 7 && r?.aviso === undefined; i++) {
    adelanto += DIA;
    r = await reanudar();
  }
  return r;
}

async function vencePlazoSinPoderEnviar() {
  M.falla = 'rechazo';
  await borrar();
  return reintentaSieteDias();
}

describe('restos (T-397)', () => {
  it('tras siete días fallando con red purga igual, avisa, y lo guardado sigue intentando', async () => {
    const r = await vencePlazoSinPoderEnviar();
    expect(delGrupo()).toEqual([]);
    expect(r?.aviso).toBe('sin_limpiar');
    expect(hayEstadoPorReponer()).toBe(true);

    vuelveLaRed();
    entra('D');
    await reanudar();
    await losDemasAbren();
    expect(visto('B')).toMatchObject({ gastos: [sinLeer], nombreDeA: 'Borrada' });
  });

  it('si ni purgar se pudo, avisa una vez que quedó sin limpiar', async () => {
    M.purgaFalla = true;
    expect((await vencePlazoSinPoderEnviar())?.aviso).toBe('sin_limpiar');
    expect(await reanudar()).toBeNull();
  });

  it('lo que nunca sale se olvida a los 30 días, aunque nadie entre', async () => {
    await vencePlazoSinPoderEnviar();
    en('A'); useAuthStore.setState({ currentUser: null });
    adelanto += 24 * DIA;
    await reanudar();
    expect(hayEstadoPorReponer()).toBe(false);
    expect(createSecureStorage('auth').getString('acct::por_reponer')).toBeUndefined();
  });

  it('un grupo que no se puede armar no se purga hasta vencer el plazo, y se avisa', async () => {
    jest.spyOn(adaptador, 'armar').mockImplementation(() => { throw new Error('roto'); });
    const r = await borrar();
    expect(r.pendiente).toBe(true);
    expect(delGrupo().length).toBeGreaterThan(0);
    jest.mocked(adaptador.armar).mockRestore();
    await reanudar();
    await losDemasAbren();
    expect(visto('B').gastos).toEqual([sinLeer]);

    en('A'); useAuthStore.setState({ currentUser: null });
    expect((await reintentaSieteDias())?.aviso).toBe('sin_limpiar');
    expect(delGrupo()).toEqual([]);
  });

  it('a quien se sumó y todavía no abrió le llega igual la clave', async () => {
    contactos('A', 'D');
    en('A');
    await sumarPorContacto('D');
    await borrar();
    en('D'); await abrir(); await abrir();
    expect(gastos()).toEqual([sinLeer]);
    expect(useUserStore.getState().getUserById(ID.A)?.name).toBe('Borrada');
  });

  it('otra cuenta del mismo teléfono vuelve a publicar lo que la purga se llevó', async () => {
    en('A');
    const claves = useGroupKeyStore.getState().keys;
    useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo()!, ID.D, syncedNow()).miembros });
    await publicar();
    cambiarCuenta('D');
    useGroupKeyStore.getState().adoptKeys(claves);
    marcarPendienteDeDrenaje(G);
    await abrir();
    const deD = gasto();
    await publicar();

    cambiarCuenta('A');
    await deleteAccount({ nombreAnonimo: 'Borrada', timeoutMs: 2000 });
    adelanto += 1000;
    cambiarCuenta('D');
    await abrir();
    await losDemasAbren();
    expect(visto('B').gastos).toEqual([sinLeer, deD].sort());
  });
});

/**
 * T-395 (SYN-F5): borrar mi cuenta nunca le saca a un grupo un gasto que los
 * demás no leyeron, aunque se corte, se cancele o venza el plazo.
 */
import {
  M, ID, G, en, abrir, parar, gasto, gastos, grupo, usuario, esperarCola, publicar, grupoConGastoSinLeer,
} from '@/src/test-utils/tresTelefonos';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { liberarScope } from '@/src/store/userScope';
import { deleteAccount, resumePendingDeletion } from '@/src/services/deleteAccount';
import { hayEstadoPorReponer } from '@/src/store/estadoPorReponer';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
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

it('sin poder enviar no se purga: el gasto sigue en el buzón aunque se desinstale', async () => {
  const delGrupo = () => M.box.filter(e => e.topic === topic).map(e => e.seq);
  const antes = delGrupo();
  M.falla = 'rate_limited';
  await borrar();
  expect(antes.length).toBeGreaterThan(0);
  expect(delGrupo()).toEqual(antes);
});

it('vence sin nadie adentro: lo repone la próxima cuenta que entre', async () => {
  M.cortarAlPurgar = true;
  await borrar();
  vuelveLaRed();
  M.falla = 'rate_limited';
  en('A'); useAuthStore.setState({ currentUser: null });
  adelanto += 8 * DIA;
  await reanudar();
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

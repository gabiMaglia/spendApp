/**
 * T-363 (B1 de QA) · Cerrar sesión o borrar la cuenta con la fila ocupada: la
 * baja tiene que salir con la sesión viva, haya o no SQL 015 en el servidor.
 */
import { AppState } from 'react-native';

const mockServidor = { sesion: true, con015: false, registrado: false, demoraAlta: 0 };
let mockDemoraToken = 0;
let mockOnToken: (() => void) | null = null;
const despues = <T,>(ms: number, v: () => T) =>
  (ms ? new Promise<T>(r => setTimeout(() => r(v()), ms)) : Promise.resolve(v()));

jest.mock('../pushPorRpc', () => ({
  registrarPushRpc: () => {
    // La sesión se mira al salir el pedido; el servidor lo aplica al contestar.
    const con = mockServidor.sesion;
    return despues(mockServidor.demoraAlta, () => {
      if (!con) return { ok: false, code: '42501' };
      mockServidor.registrado = true;
      return { ok: true };
    });
  },
  desregistrarPushRpc: async () => {
    if (!mockServidor.sesion && !mockServidor.con015) return { ok: false, code: '42501' };
    mockServidor.registrado = false;
    return { ok: true };
  },
}));
jest.mock('../pushNativo', () => ({
  permisoConcedido: async () => true,
  tokenExpo: () => despues(mockDemoraToken, () => 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]'),
  alCambiarToken: (cb: () => void) => { mockOnToken = cb; return () => {}; },
  limpiarPushMostradas: () => {},
}));
jest.mock('../regSecret', () => ({ leerOCrearSecreto: async () => 'x'.repeat(64) }));
jest.mock('../topicsDeGrupos', () => ({ topicsDeMisGrupos: async () => ['a'.repeat(64)] }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({ isRelayConfigured: () => true }));
jest.mock('@/src/sync/sesion/relaySessionStorage', () => ({
  encolarOperacionDeSesion: <T,>(fn: () => Promise<T>) => fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

import { iniciarPush, __resetPush } from '../iniciarPush';
import { bajarPushEnLaColaDeSesion } from '../bajaDePush';
import { bajaDePushAntesDeBorrar } from '@/src/services/deleteAccountRed';
import { useAuthStore } from '@/src/store/authStore';
import i18n from '@/src/i18n';
import type { User } from '@/src/types/models';

let soltar: () => void;
let cambioDeEstado: (s: string) => void;
const pasar = (ms = 2_100) => jest.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  jest.useFakeTimers();
  Object.assign(mockServidor, { sesion: true, con015: false, registrado: false, demoraAlta: 0 });
  mockDemoraToken = 0;
  __resetPush();
  await i18n.changeLanguage('es');
  useAuthStore.setState({ currentUser: { id: 'u1' } as User, isLoading: false });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: (s: string) => void) => {
    cambioDeEstado = cb;
    return { remove: jest.fn() };
  }) as never);
  soltar = iniciarPush();
  await pasar();
  expect(mockServidor.registrado).toBe(true);
});
afterEach(() => { soltar(); jest.restoreAllMocks(); jest.useRealTimers(); });

/** La sonda de QA: el token rota y Expo tarda 10 s, así que la fila queda ocupada. */
async function filaOcupada() {
  mockDemoraToken = 10_000;
  mockOnToken!();
  await pasar();
}

/** Como la app: espera la baja (con su tope) y recién ahí se cierra la sesión del buzón. */
async function salir(baja: () => Promise<void>) {
  void baja().then(() => { mockServidor.sesion = false; });
  useAuthStore.setState({ currentUser: null });
  await pasar(60_000);
}

describe.each([
  ['cerrar sesión', () => bajarPushEnLaColaDeSesion()],
  ['borrar la cuenta', () => bajaDePushAntesDeBorrar(8_000)],
])('%s', (_n, baja) => {
  it.each([[false], [true]])('con la fila ocupada no queda registro (015 aplicado: %s)', async con015 => {
    mockServidor.con015 = con015;
    await filaOcupada();
    await salir(baja);
    expect(mockServidor.sesion).toBe(false);
    expect(mockServidor.registrado).toBe(false);
  });

  it('sin 015, un alta lenta que llega después queda anotada y se baja al haber sesión', async () => {
    mockServidor.demoraAlta = 10_000;
    await i18n.changeLanguage('pt');
    await pasar(); // el alta nueva ya salió y tarda 10 s
    await salir(baja);

    mockServidor.sesion = true; // vuelve a haber sesión del buzón
    cambioDeEstado('active');
    await pasar();

    expect(mockServidor.registrado).toBe(false);
  });
});

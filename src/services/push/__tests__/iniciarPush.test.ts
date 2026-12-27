/** T-299 · el cableado: qué eventos de la app reconcilian el registro de push. */
import { AppState } from 'react-native';

const mockRegistrar = jest.fn();
const mockDesregistrar = jest.fn();
const mockToken = jest.fn();
const mockLimpiar = jest.fn();
const mockTopics = jest.fn();
let mockOnToken: (() => void) | null = null;
let mockRelay = true;

jest.mock('../pushPorRpc', () => ({
  registrarPushRpc: (a: unknown) => mockRegistrar(a),
  desregistrarPushRpc: (s: string) => mockDesregistrar(s),
}));
jest.mock('../pushNativo', () => ({
  permisoConcedido: async () => true,
  tokenExpo: () => mockToken(),
  alCambiarToken: (cb: () => void) => { mockOnToken = cb; return () => { mockOnToken = null; }; },
  limpiarPushMostradas: () => mockLimpiar(),
}));
jest.mock('../regSecret', () => ({ leerOCrearSecreto: async () => 'x'.repeat(64) }));
jest.mock('../topicsDeGrupos', () => ({ topicsDeMisGrupos: () => mockTopics() }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({ isRelayConfigured: () => mockRelay }));
jest.mock('@/src/sync/sesion/relaySessionStorage', () => ({
  encolarOperacionDeSesion: <T,>(fn: () => Promise<T>) => fn(),
}));

import i18n from '@/src/i18n';
import { iniciarPush, darDeBajaPush, __resetPush } from '../iniciarPush';
import { useAuthStore } from '@/src/store/authStore';
import { setUltimaSesionConocida } from '@/src/sync/sesion/sessionStatus';
import type { User } from '@/src/types/models';

const T = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOPIC = 'a'.repeat(64);
let cambioDeEstado: ((s: string) => void) | null = null;
let baja: () => void;

async function pasar(ms = 2_100) { await jest.advanceTimersByTimeAsync(ms); }

beforeEach(async () => {
  jest.useFakeTimers();
  [mockRegistrar, mockDesregistrar, mockToken, mockLimpiar, mockTopics].forEach(m => m.mockReset());
  mockRegistrar.mockResolvedValue({ ok: true });
  mockDesregistrar.mockResolvedValue({ ok: true });
  mockToken.mockResolvedValue(T);
  mockTopics.mockResolvedValue([TOPIC]);
  mockRelay = true;
  __resetPush();
  await i18n.changeLanguage('es');
  useAuthStore.setState({ currentUser: { id: 'u1' } as User });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: (s: string) => void) => {
    cambioDeEstado = cb;
    return { remove: jest.fn() };
  }) as never);
  baja = iniciarPush();
});
afterEach(() => { baja(); jest.restoreAllMocks(); jest.useRealTimers(); });

describe('iniciarPush', () => {
  it('registra al arrancar, tras el debounce', async () => {
    await pasar();
    expect(mockRegistrar).toHaveBeenCalledWith({ secreto: 'x'.repeat(64), token: T, topics: [TOPIC], lang: 'es' });
  });

  it('cambiar de idioma re-declara con el idioma nuevo', async () => {
    await pasar();
    await i18n.changeLanguage('pt');
    await pasar();
    expect(mockRegistrar).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'pt' }));
  });

  it('un idioma fuera de es/en/pt cae a es (el servidor lo rechazaría)', async () => {
    await pasar();
    await i18n.changeLanguage('fr');
    mockRegistrar.mockClear();
    await pasar();
    expect(mockRegistrar).not.toHaveBeenCalled(); // sigue siendo 'es': nada cambió
  });

  it('cambia el conjunto de grupos (cambia el usuario) ⇒ re-declara', async () => {
    await pasar();
    mockTopics.mockResolvedValue([TOPIC, 'b'.repeat(64)]);
    useAuthStore.setState({ currentUser: { id: 'u2' } as User });
    await pasar();
    expect(mockRegistrar).toHaveBeenLastCalledWith(expect.objectContaining({ topics: [TOPIC, 'b'.repeat(64)] }));
  });

  it('el token rota ⇒ lo vuelve a pedir y re-declara', async () => {
    await pasar();
    mockToken.mockResolvedValue('ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]');
    mockOnToken!();
    await pasar();
    expect(mockRegistrar).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]' }));
  });

  it('no le pregunta el token a Expo en cada disparo (se recuerda por corrida)', async () => {
    await pasar();
    for (let i = 0; i < 3; i++) { useAuthStore.setState({ currentUser: { id: `x${i}` } as User }); await pasar(); }
    expect(mockToken).toHaveBeenCalledTimes(1);
  });

  it('volver a primer plano limpia los push mostrados y reconcilia', async () => {
    await pasar();
    mockTopics.mockResolvedValue(['c'.repeat(64)]);
    cambioDeEstado!('active');
    await pasar();
    expect(mockLimpiar).toHaveBeenCalled();
    expect(mockRegistrar).toHaveBeenCalledTimes(2);
  });

  it('pasar a background no hace nada', async () => {
    await pasar();
    mockLimpiar.mockClear();
    cambioDeEstado!('background');
    expect(mockLimpiar).not.toHaveBeenCalled();
  });

  it('un invitado que recién consigue su sesión anónima se registra entonces', async () => {
    mockRegistrar.mockResolvedValueOnce({ ok: false, code: '28000' });
    await pasar();
    expect(mockRegistrar).toHaveBeenCalledTimes(1);
    setUltimaSesionConocida('anonymous');
    await pasar();
    expect(mockRegistrar).toHaveBeenCalledTimes(2);
  });

  it('al soltar el cableado deja de reaccionar', async () => {
    await pasar();
    baja();
    mockRegistrar.mockClear();
    await i18n.changeLanguage('en');
    await pasar();
    expect(mockRegistrar).not.toHaveBeenCalled();
  });
});

describe('darDeBajaPush (logout / borrar cuenta)', () => {
  it('da de baja con el secreto de la instalación', async () => {
    await pasar();
    await darDeBajaPush();
    expect(mockDesregistrar).toHaveBeenCalledWith('x'.repeat(64));
  });
});

describe('cerrar sesión sin internet', () => {
  it('la baja queda pendiente y sale al volver a la app, ya con red', async () => {
    useAuthStore.setState({ isLoading: false });
    await pasar();
    mockDesregistrar.mockResolvedValue({ ok: false, mensaje: 'Failed to fetch' });
    useAuthStore.setState({ currentUser: null });
    await pasar();

    mockDesregistrar.mockResolvedValue({ ok: true });
    mockDesregistrar.mockClear();
    cambioDeEstado!('active');
    await pasar();

    expect(mockDesregistrar).toHaveBeenCalledWith('x'.repeat(64));
  });
});

describe('arranque sin sesión (T-351)', () => {
  it('cuando termina de cargar y no hay usuario, manda la baja pendiente', async () => {
    useAuthStore.setState({ isLoading: true });
    await pasar();
    useAuthStore.setState({ currentUser: null });
    await pasar();
    expect(mockDesregistrar).not.toHaveBeenCalled();

    useAuthStore.setState({ isLoading: false });
    await pasar();

    expect(mockDesregistrar).toHaveBeenCalledWith('x'.repeat(64));
  });
});

/**
 * T-405: cambiar de cuenta con el arranque de la anterior todavía leyendo. La
 * nueva hace el suyo entero y lo que quede del viejo no toca nada.
 * `startRelay` y la sesión del buzón son los reales.
 */
import { startRelay, stopRelay, reiniciarSyncPorCambioDeCuenta, POLL_CAIDO_MS } from '../relayEngine';
import * as publicacion from '../agendaDePublicacion';
import * as drenaje from '../agendaDeDrenaje';
import * as renovacion from '../renovacion';
import * as gancho from '../ganchoPostSync';
import * as sesion from '@/src/sync/sesion/relaySession';
import * as contactos from '@/src/sync/contactos/motorDeContactos';
import * as reclamos from '@/src/sync/invitaciones/reclamosPendientes';
import * as cripto from '@/src/sync/nucleo/envelopeCrypto';
import { alTerminarLectura, pedirRelectura } from '../lecturaTerminada';
import { __resetRelaySession, ensureRelaySession, reabrirSesionAnonima } from '@/src/sync/sesion/relaySession';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { Group, User } from '@/src/types/models';

let mockSesion: { user: { id: string; is_anonymous: boolean } } | null = null;
const mockAlta = jest.fn(async () => {
  mockSesion = { user: { id: 's', is_anonymous: true } };
  return { data: { session: mockSesion }, error: null };
});
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  isRelayConfigured: () => true,
  subscribeTopic: jest.fn(() => jest.fn()),
  sendEnvelope: jest.fn(async () => ({ ok: true, seq: 1 })),
  fetchSince: jest.fn(async () => ({ ok: true, envelopes: [], cursor: 0, more: false })),
  deleteMyEnvelopes: jest.fn(async () => ({ ok: true, deleted: 0 })),
  esFuncionAusente: () => false,
  getRelayClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: mockSesion }, error: null }),
      signInAnonymously: mockAlta,
      signOut: async () => { mockSesion = null; },
      startAutoRefresh: () => {},
      stopAutoRefresh: () => {},
    },
    from: () => { throw new Error('sin directorio'); },
    rpc: async () => ({ data: null, error: { message: 'sin rpc' } }),
  }),
}));
const mockCaptcha = jest.fn();
jest.mock('@/src/sync/sesion/captchaBridge', () => ({
  requestCaptchaToken: () => mockCaptcha(), onCaptchaInteractiveChange: () => () => {},
}));
const mockInvitaciones = jest.fn();
jest.mock('@/src/sync/invitaciones/inviteEngine', () => ({
  activeInvites: () => [], processInvite: jest.fn(), processAllInvites: () => mockInvitaciones(),
}));
const mockContactos = jest.fn();
jest.mock('@/src/sync/contactos/contactInviteEngine', () => ({ processAllContactInvites: () => mockContactos() }));
const mockBuzones = jest.fn();
const mockMisBuzones = jest.fn();
jest.mock('@/src/sync/invitaciones/suscripciones', () => ({
  subscribeInvites: () => mockBuzones(), subscribeContacts: () => mockMisBuzones(), crearOnInviteNews: () => jest.fn(),
}));

const suscribe = jest.requireMock('@/src/sync/adaptadores/supabase/relay').subscribeTopic as jest.Mock;
const publicar = jest.spyOn(publicacion, 'reintentarPublicacionesPendientes');

/** Una promesa que el test suelta cuando quiere. */
function colgada<T>() {
  let soltar!: (v: T) => void;
  const promesa = new Promise<T>(ok => { soltar = ok; });
  return { promesa, soltar };
}
const vuelta = async () => { for (let i = 0; i < 30; i++) await jest.advanceTimersByTimeAsync(1); };
/** El motor cede el hilo con timers: esperar un arranque exige avanzarlos. */
const correr = async (p: Promise<void>) => {
  let listo = false;
  void p.then(() => { listo = true; });
  for (let i = 0; i < 300 && !listo; i++) await jest.advanceTimersByTimeAsync(100);
  expect(listo).toBe(true);
};

/** Entra una cuenta con un grupo propio, como la deja `rehydrateForActiveUser`. */
function entra(id: string): void {
  useAuthStore.setState({ currentUser: { id } as User });
  useGroupKeyStore.setState({ keys: [] });
  useGroupStore.setState({ groups: [{
    id: `g-${id}`, name: id, memberIds: [id], currency: 'ARS', createdAt: 0, createdById: id,
    miembros: {}, updatedAt: 1, isDeleted: false,
  } as Group], isLoading: false });
  useGroupKeyStore.getState().ensureKey(`g-${id}`);
}
/** El cambio como lo hace `session.ts`: corta y arranca la nueva con captcha. */
function cambiaA(id: string | null): Promise<void> {
  if (id) entra(id); else useAuthStore.setState({ currentUser: null });
  reiniciarSyncPorCambioDeCuenta();
  return startRelay(true);
}

const lecturas: boolean[] = [];
let soltarOyente: () => void;

beforeEach(() => {
  jest.useFakeTimers();
  createSecureStorage('groupkeys').clearAll();
  __resetRelaySession();
  mockSesion = null;
  jest.clearAllMocks();
  mockCaptcha.mockReset().mockResolvedValue({ status: 'ok', token: 't' });
  mockInvitaciones.mockReset().mockResolvedValue([]);
  mockContactos.mockReset().mockResolvedValue(false);
  mockBuzones.mockReset().mockResolvedValue([]);
  mockMisBuzones.mockReset().mockResolvedValue([]);
  useAuthStore.setState({ currentUser: null });
  lecturas.length = 0;
  soltarOyente = alTerminarLectura(ok => lecturas.push(ok));
});
afterEach(() => {
  soltarOyente();
  stopRelay();
  jest.useRealTimers();
});

it('la cuenta nueva arranca el suyo sin esperar el colgado de la anterior', async () => {
  const deA = colgada<string[]>();
  mockInvitaciones.mockReturnValueOnce(deA.promesa);
  entra('a');
  void startRelay(true);
  await vuelta();

  void cambiaA('b');
  await vuelta();

  expect(mockInvitaciones).toHaveBeenCalledTimes(2);
  expect(suscribe).toHaveBeenCalledTimes(1);
  expect(lecturas).toEqual([true]);
  expect(publicar).toHaveBeenCalledTimes(1);

  // Lo que quedaba de «a» termina después y no hace nada.
  deA.soltar([]);
  await vuelta();
  await jest.advanceTimersByTimeAsync(25_000);
  expect(suscribe).toHaveBeenCalledTimes(1);
  expect(mockContactos.mock.calls.length).toBeGreaterThan(0);
  expect(publicar.mock.calls.length).toBe(1 + Math.floor(25_000 / POLL_CAIDO_MS));
});

it('el arranque viejo no avisa lectura ni suelta el candado de la nueva, ni al vencer su tope', async () => {
  const deA = colgada<string[]>();
  const deB = colgada<string[]>();
  mockInvitaciones.mockReturnValueOnce(deA.promesa).mockReturnValueOnce(deB.promesa);
  entra('a');
  void startRelay(true);
  await vuelta();
  await jest.advanceTimersByTimeAsync(10_000);
  const arranqueB = cambiaA('b');
  await vuelta();

  deA.soltar([]);
  await jest.advanceTimersByTimeAsync(11_000); // vence el tope de «a», no el de «b»

  expect(lecturas).toEqual([]);
  expect(publicar).not.toHaveBeenCalled();
  expect(startRelay()).toBe(arranqueB);
  deB.soltar([]);
  await vuelta();
  expect(lecturas).toEqual([true]);
});

it('una suscripción de buzones que termina tarde se suelta', async () => {
  const deA = colgada<(() => void)[]>();
  mockBuzones.mockReturnValueOnce(deA.promesa);
  entra('a');
  void startRelay(true);
  await vuelta();
  await correr(cambiaA('b'));
  const off = jest.fn();
  deA.soltar([off]);
  await vuelta();
  expect(off).toHaveBeenCalledTimes(1);
});

it('la nueva pide su propio captcha aunque el de la anterior siga en vuelo y falle', async () => {
  const deA = colgada<{ status: string }>();
  mockCaptcha.mockReturnValueOnce(deA.promesa);
  entra('a');
  void startRelay(true);
  await vuelta();

  const arranqueB = cambiaA('b');
  deA.soltar({ status: 'failed' });
  await vuelta();
  await correr(arranqueB);

  expect(mockCaptcha).toHaveBeenCalledTimes(2);
  expect(mockAlta).toHaveBeenCalledTimes(1);
  expect(suscribe).toHaveBeenCalledTimes(1);
});

it('con la misma cuenta, dos llamadas son un solo arranque', async () => {
  entra('a');
  const uno = startRelay(true);
  expect(startRelay()).toBe(uno);
  await correr(uno);
  expect(mockInvitaciones).toHaveBeenCalledTimes(1);
});

it('sin usuario → login: la cuenta arranca aunque el de sin usuario siga colgado', async () => {
  const sinUsuario = colgada<string[]>();
  mockInvitaciones.mockReturnValueOnce(sinUsuario.promesa);
  void startRelay();
  await vuelta();

  entra('a'); // primera hidratación: sin corte previo
  await correr(startRelay(true));

  expect(mockCaptcha).toHaveBeenCalledTimes(1);
  expect(suscribe).toHaveBeenCalledTimes(1);
  sinUsuario.soltar([]);
  await vuelta();
  expect(suscribe).toHaveBeenCalledTimes(1);
});

it('cerrar sesión: el arranque que quedaba no publica ni avisa', async () => {
  const deA = colgada<string[]>();
  mockInvitaciones.mockReturnValueOnce(deA.promesa);
  entra('a');
  void startRelay(true);
  await vuelta();
  await correr(cambiaA(null));
  const antes = { avisos: lecturas.length, publicadas: publicar.mock.calls.length };

  deA.soltar([]);
  await vuelta();

  expect(suscribe).not.toHaveBeenCalled();
  expect({ avisos: lecturas.length, publicadas: publicar.mock.calls.length }).toEqual(antes);
});

it('cortar el motor y volver a arrancar la misma cuenta no devuelve el arranque muerto', async () => {
  const viejo = colgada<string[]>();
  mockInvitaciones.mockReturnValueOnce(viejo.promesa);
  entra('a');
  void startRelay(true);
  await vuelta();
  stopRelay();
  await correr(startRelay());
  expect(suscribe).toHaveBeenCalledTimes(1);
});

it('una relectura del poll en vuelo durante el cambio no avisa ni publica por la nueva', async () => {
  await correr(cambiaA('a'));
  const deA = colgada<boolean>();
  mockContactos.mockReturnValueOnce(deA.promesa);
  pedirRelectura();
  await vuelta();

  const deB = colgada<string[]>();
  mockInvitaciones.mockReturnValueOnce(deB.promesa);
  void cambiaA('b');
  await vuelta();
  lecturas.length = 0;
  publicar.mockClear();

  deA.soltar(false);
  await vuelta();

  expect(lecturas).toEqual([]);
  expect(publicar).not.toHaveBeenCalled();
});

/**
 * Cada paso, en el orden en que corre: con un corte mientras uno espera, ninguno
 * de los que siguen llega a correr.
 */
type Paso = [string, () => jest.Mock];
const espia = <T extends object>(mod: T, nombre: keyof T, valor: unknown) => () =>
  jest.spyOn(mod, nombre as never).mockResolvedValue(valor as never) as unknown as jest.Mock;
const RECLAMOS: Paso = ['reclamos', espia(reclamos, 'reintentarReclamos', 0)];
const SESION: Paso = ['sesión', espia(sesion, 'ensureRelaySession', 'anonymous')];
const COLA: Paso[] = [
  ['publicar', espia(publicacion, 'reintentarPublicacionesPendientes', undefined)],
  ['entregar', espia(contactos, 'entregarAnunciosPendientes', undefined)],
  ['renovar', espia(renovacion, 'renovarSinRomper', undefined)],
  ['gancho', espia(gancho, 'ejecutarGanchoPostSync', undefined)],
];
const ARRANQUE: Paso[] = [
  SESION,
  ['invitaciones', () => mockInvitaciones],
  ['contactos', () => mockContactos],
  ['derivar el buzón', espia(cripto, 'deriveTopic', 't')],
  ['buzones de invitación', () => mockBuzones],
  ['mis buzones', () => mockMisBuzones],
  ['anunciar la tarjeta', espia(contactos, 'anunciarMiTarjeta', undefined)],
  ['bajar contactos', espia(contactos, 'drainContactsNow', undefined)],
  ['bajar grupos', espia(drenaje, 'drainAll', 0)],
  ['bajar el adoptado', espia(drenaje, 'drainNow', 0)],
  ['reenviar claves', espia(contactos, 'reenviarClavesDeGrupo', undefined)],
  ...COLA,
];
const RELECTURA: Paso[] = [
  SESION,
  ['bajar contactos', espia(contactos, 'drainContactsNow', undefined)],
  ['bajar grupos', espia(drenaje, 'drainAll', 0)],
  ['contactos', () => mockContactos],
  ...COLA,
  RECLAMOS,
];

async function cortadoEn(pasos: Paso[], indice: number, correrlo: () => void) {
  const mocks = pasos.map(([, m]) => m());
  const colgado = colgada<unknown>();
  mocks[indice]!.mockReturnValueOnce(colgado.promesa);
  correrlo();
  await vuelta();
  expect(mocks[indice]).toHaveBeenCalled();
  stopRelay();
  mocks.slice(indice + 1).forEach(m => m.mockClear());
  colgado.soltar(indice >= 0 ? [] : undefined);
  await vuelta();
  pasos.slice(indice + 1).forEach(([nombre], i) => {
    // `toEqual` con el nombre: así el fallo dice qué paso corrió de más.
    expect([nombre, mocks[indice + 1 + i]!.mock.calls.length]).toEqual([nombre, 0]);
  });
}

describe('un corte durante el arranque', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each(ARRANQUE.map(([n], i) => [n, i] as const))('esperando «%s», no sigue', async (_n, i) => {
    mockInvitaciones.mockResolvedValue(['g-a']);
    entra('a');
    await cortadoEn(ARRANQUE, i, () => { void startRelay(true); });
  });
});

describe('un corte durante la relectura del poll', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each(RELECTURA.map(([n], i) => [n, i] as const))('esperando «%s», no sigue', async (_n, i) => {
    await correr(cambiaA('a'));
    await cortadoEn(RELECTURA, i, () => { pedirRelectura(); });
  });
});

it('la sesión de la anterior que termina tarde no suelta la que pidió la nueva', async () => {
  const primera = ensureRelaySession(false);
  void reabrirSesionAnonima();
  const segunda = ensureRelaySession(false);
  expect(segunda).not.toBe(primera);
  await primera;
  expect(ensureRelaySession(false)).toBe(segunda);
  await segunda;
});

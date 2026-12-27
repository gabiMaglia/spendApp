/**
 * T-299 (ADR-018) · Cuándo se registra, se re-registra y se da de baja el push.
 * El registro es DECLARATIVO: el servidor deja exactamente los topics que se
 * mandan, así que lo que se testea es qué estado se declara y cuándo se calla.
 */
import {
  crearRegistradorPush, TOPE_TOPICS, type DepsRegistroPush, type ResultadoRpc,
} from '../registroPush';

const HORA = 3_600_000;
const T1 = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const T2 = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';
const topic = (n: number) => n.toString(16).padStart(64, '0');

function armar(over: Partial<DepsRegistroPush> = {}) {
  let ahora = 1_000_000;
  let registrado = false;
  const deps: DepsRegistroPush = {
    relayConfigurado: () => true,
    haySesionDeApp: () => true,
    sesionCargada: () => true,
    permiso: async () => true,
    tokenExpo: async () => T1,
    topics: async () => [topic(2), topic(1)],
    idioma: () => 'es',
    secreto: async () => 's'.repeat(64),
    registrar: jest.fn(async (): Promise<ResultadoRpc> => ({ ok: true })),
    desregistrar: jest.fn(async (): Promise<ResultadoRpc> => ({ ok: true })),
    ahora: () => ahora,
    hayRegistro: { leer: () => registrado, escribir: (b: boolean) => { registrado = b; } },
    ...over,
  };
  return {
    deps,
    reg: crearRegistradorPush(deps),
    avanzar: (ms: number) => { ahora += ms; },
    registrar: deps.registrar as jest.Mock,
    desregistrar: deps.desregistrar as jest.Mock,
    marca: () => registrado,
  };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe('registro declarativo', () => {
  it('declara token, topics (ordenados, sin repetir), idioma y secreto', async () => {
    const t = armar({ topics: async () => [topic(2), topic(1), topic(2)] });
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(1);
    expect(t.registrar).toHaveBeenCalledWith({
      secreto: 's'.repeat(64), token: T1, topics: [topic(1), topic(2)], lang: 'es',
    });
    expect(t.marca()).toBe(true);
  });

  it('si nada cambió no vuelve a llamar (dedupe)', async () => {
    const t = armar();
    await t.reg.sincronizar();
    await t.reg.sincronizar();
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['grupos', { topics: async () => [topic(1), topic(2), topic(3)] }],
    ['idioma', { idioma: () => 'pt' as const }],
    ['token', { tokenExpo: async () => T2 }],
  ])('cambia %s ⇒ re-declara', async (_n, cambio) => {
    const t = armar();
    await t.reg.sincronizar();
    Object.assign(t.deps, cambio);
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(2);
  });

  it('recorta a 64 topics, de forma estable', async () => {
    const muchos = Array.from({ length: 80 }, (_, i) => topic(i));
    const t = armar({ topics: async () => [...muchos].reverse() });
    await t.reg.sincronizar();
    const enviados = t.registrar.mock.calls[0][0].topics as string[];
    expect(enviados).toHaveLength(TOPE_TOPICS);
    expect(enviados).toEqual([...muchos].sort().slice(0, TOPE_TOPICS));
  });

  it('refresca el vencimiento (30 días) tras 7 sin cambios', async () => {
    const t = armar();
    await t.reg.sincronizar();
    t.avanzar(6 * 24 * HORA);
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(1);
    t.avanzar(2 * 24 * HORA);
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(2);
  });
});

describe('cuándo NO registra', () => {
  it.each([
    ['relay sin configurar', { relayConfigurado: () => false }],
    ['sin usuario', { haySesionDeApp: () => false }],
    ['sin secreto (SecureStore no abre)', { secreto: async () => null }],
    ['sin token (Android sin google-services)', { tokenExpo: async () => null }],
  ])('%s', async (_n, cambio) => {
    const t = armar(cambio);
    await t.reg.sincronizar();
    expect(t.registrar).not.toHaveBeenCalled();
    expect(t.desregistrar).not.toHaveBeenCalled();
  });

  it('sin permiso y nunca registrado: no llama a nada', async () => {
    const t = armar({ permiso: async () => false });
    await t.reg.sincronizar();
    expect(t.registrar).not.toHaveBeenCalled();
    expect(t.desregistrar).not.toHaveBeenCalled();
  });

  it('un token que lanza se trata como sin token, sin romper', async () => {
    const t = armar({ tokenExpo: async () => { throw new Error('sin FCM'); } });
    await expect(t.reg.sincronizar()).resolves.toBeUndefined();
    expect(t.registrar).not.toHaveBeenCalled();
  });
});

describe('baja', () => {
  it('permiso revocado tras haber registrado ⇒ da de baja una sola vez', async () => {
    const t = armar();
    await t.reg.sincronizar();
    Object.assign(t.deps, { permiso: async () => false });
    await t.reg.sincronizar();
    await t.reg.sincronizar();
    expect(t.desregistrar).toHaveBeenCalledTimes(1);
    expect(t.desregistrar).toHaveBeenCalledWith('s'.repeat(64));
    expect(t.marca()).toBe(false);
  });

  it('sin grupos tras haber registrado ⇒ baja', async () => {
    const t = armar();
    await t.reg.sincronizar();
    Object.assign(t.deps, { topics: async () => [] });
    await t.reg.sincronizar();
    expect(t.desregistrar).toHaveBeenCalledTimes(1);
  });

  it('darDeBaja (logout / borrar cuenta) llama a unregister y olvida el dedupe', async () => {
    const t = armar();
    await t.reg.sincronizar();
    await t.reg.darDeBaja();
    expect(t.desregistrar).toHaveBeenCalledWith('s'.repeat(64));
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(2); // el mismo estado vuelve a declararse
  });

  it('darDeBaja sin haber registrado nunca no toca la red', async () => {
    const t = armar();
    await t.reg.darDeBaja();
    expect(t.desregistrar).not.toHaveBeenCalled();
  });

  it('darDeBaja reintenta (acotado) ante un error de red y se rinde', async () => {
    const t = armar();
    await t.reg.sincronizar();
    t.desregistrar.mockResolvedValue({ ok: false, mensaje: 'Failed to fetch' });
    const p = t.reg.darDeBaja();
    await jest.advanceTimersByTimeAsync(10_000);
    await p;
    expect(t.desregistrar).toHaveBeenCalledTimes(3);
  });

  it('darDeBaja se corta ante «sin sesión» (28000): reintentar no lo arregla', async () => {
    const t = armar();
    await t.reg.sincronizar();
    t.desregistrar.mockResolvedValue({ ok: false, code: '28000' });
    await t.reg.darDeBaja();
    expect(t.desregistrar).toHaveBeenCalledTimes(1);
  });

  it('un alta en vuelo durante el logout no llega a registrar', async () => {
    let soltar!: (v: string) => void;
    const t = armar({ tokenExpo: () => new Promise<string>(r => { soltar = r; }) });
    t.deps.hayRegistro.escribir(true);
    const enVuelo = t.reg.sincronizar();
    await jest.advanceTimersByTimeAsync(0); // ya está esperando el token
    const baja = t.reg.darDeBaja(); // espera su turno detrás del alta
    soltar(T1);
    await baja;
    await enVuelo;
    expect(t.registrar).not.toHaveBeenCalled();
  });
});

describe('errores del servidor', () => {
  it('22023 (parámetros inválidos): no reintenta, y el mismo estado no se vuelve a mandar', async () => {
    const t = armar();
    t.registrar.mockResolvedValue({ ok: false, code: '22023' });
    await t.reg.sincronizar();
    await jest.advanceTimersByTimeAsync(24 * HORA);
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(1);
    // …pero un estado distinto sí se intenta.
    Object.assign(t.deps, { idioma: () => 'en' as const });
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(2);
  });

  it('28000 (sin sesión): no agenda reintento; el próximo disparo sí intenta', async () => {
    const t = armar();
    t.registrar.mockResolvedValueOnce({ ok: false, code: '28000' });
    await t.reg.sincronizar();
    await jest.advanceTimersByTimeAsync(HORA);
    expect(t.registrar).toHaveBeenCalledTimes(1);
    await t.reg.sincronizar();
    expect(t.registrar).toHaveBeenCalledTimes(2);
  });

  it('error de red: reintenta con espera creciente, máximo 3 veces', async () => {
    const t = armar();
    t.registrar.mockResolvedValue({ ok: false, mensaje: 'Failed to fetch' });
    await t.reg.sincronizar();
    await jest.advanceTimersByTimeAsync(HORA);
    expect(t.registrar).toHaveBeenCalledTimes(4); // 1 + 3 reintentos
    await jest.advanceTimersByTimeAsync(24 * HORA);
    expect(t.registrar).toHaveBeenCalledTimes(4);
  });

  it('respeta el tope de 30 altas por hora: se calla y retoma al liberarse', async () => {
    const t = armar();
    for (let i = 0; i < 40; i++) {
      Object.assign(t.deps, { topics: async () => [topic(i)] });
      await t.reg.sincronizar();
    }
    const antes = t.registrar.mock.calls.length;
    expect(antes).toBeLessThanOrEqual(28);
    t.avanzar(HORA + 1);
    await t.reg.sincronizar();
    expect(t.registrar.mock.calls.length).toBe(antes + 1);
  });
});

describe('debounce de pedir()', () => {
  it('una ráfaga de cambios produce un solo registro', async () => {
    const t = armar();
    t.reg.pedir(); t.reg.pedir(); t.reg.pedir();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(t.registrar).toHaveBeenCalledTimes(1);
  });

  it('detener() cancela lo que estaba agendado', async () => {
    const t = armar();
    t.reg.pedir();
    t.reg.detener();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(t.registrar).not.toHaveBeenCalled();
  });
});

describe('baja pendiente (T-321: cerrar sesión sin internet)', () => {
  const sinRed: ResultadoRpc = { ok: false, mensaje: 'Failed to fetch' };

  async function cerrarSesionSinRed(t: ReturnType<typeof armar>) {
    await t.reg.sincronizar();
    t.desregistrar.mockResolvedValue(sinRed);
    const p = t.reg.darDeBaja();
    Object.assign(t.deps, { haySesionDeApp: () => false });
    await jest.advanceTimersByTimeAsync(10_000);
    await p;
    t.desregistrar.mockClear();
    t.registrar.mockClear();
  }

  it('al volver la conexión se reintenta sola, aunque haya pasado una hora', async () => {
    const t = armar();
    await cerrarSesionSinRed(t);
    await jest.advanceTimersByTimeAsync(HORA);
    expect(t.marca()).toBe(true);

    t.desregistrar.mockResolvedValue({ ok: true });
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(t.marca()).toBe(false);
    expect(t.registrar).not.toHaveBeenCalled();
  });

  it('al abrir la app sin sesión, con la marca puesta, se da de baja', async () => {
    const t = armar({ haySesionDeApp: () => false });
    t.deps.hayRegistro.escribir(true);
    await t.reg.sincronizar();
    expect(t.desregistrar).toHaveBeenCalledWith('s'.repeat(64));
    expect(t.marca()).toBe(false);
  });

  it('mientras la sesión todavía no se cargó no da de baja nada', async () => {
    const t = armar({ haySesionDeApp: () => false, sesionCargada: () => false });
    t.deps.hayRegistro.escribir(true);
    await t.reg.sincronizar();
    expect(t.desregistrar).not.toHaveBeenCalled();
  });

  it('si entra otra cuenta, la baja pendiente no toca su registro', async () => {
    const t = armar();
    await cerrarSesionSinRed(t);

    Object.assign(t.deps, { haySesionDeApp: () => true });
    t.desregistrar.mockResolvedValue({ ok: true });
    await t.reg.sincronizar();
    await jest.advanceTimersByTimeAsync(HORA);

    expect(t.registrar).toHaveBeenCalledTimes(1);
    expect(t.desregistrar).not.toHaveBeenCalled();
    expect(t.marca()).toBe(true);
  });

  it('borrar la cuenta sin red no vuelve a registrar al que se está yendo', async () => {
    const t = armar();
    await t.reg.sincronizar();
    t.desregistrar.mockResolvedValue(sinRed);
    const p = t.reg.darDeBaja();
    await jest.advanceTimersByTimeAsync(HORA);
    await p;
    expect(t.registrar).toHaveBeenCalledTimes(1);
  });
});

describe('cuándo deja de insistir con la baja (T-351)', () => {
  const sinRed: ResultadoRpc = { ok: false, mensaje: 'Failed to fetch' };

  it.each(['42501', 'PGRST202'])('con %s no la reintenta sin fin', async code => {
    const t = armar();
    await t.reg.sincronizar();
    t.desregistrar.mockResolvedValue({ ok: false, code });
    const p = t.reg.darDeBaja();
    Object.assign(t.deps, { haySesionDeApp: () => false });
    await jest.advanceTimersByTimeAsync(10_000);
    await p;
    t.desregistrar.mockClear();

    await jest.advanceTimersByTimeAsync(HORA);

    expect(t.desregistrar).not.toHaveBeenCalled();
  });

  it('si entra alguien mientras insiste, no toca su registro', async () => {
    const t = armar({ haySesionDeApp: () => false });
    t.deps.hayRegistro.escribir(true);
    t.desregistrar.mockImplementationOnce(async () => {
      Object.assign(t.deps, { haySesionDeApp: () => true });
      return sinRed;
    });

    const p = t.reg.darDeBaja();
    await jest.advanceTimersByTimeAsync(10_000);
    await p;

    expect(t.desregistrar).toHaveBeenCalledTimes(1);
    expect(t.marca()).toBe(true);
  });
});

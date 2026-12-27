/**
 * T-363 · La baja y el alta del push van en fila: una respuesta atrasada no
 * puede pisar lo que se pidió después.
 */
import { crearRegistradorPush, type DepsRegistroPush, type ResultadoRpc } from '../registroPush';

const HORA = 3_600_000;
const OK: ResultadoRpc = { ok: true };
const SIN_RED: ResultadoRpc = { ok: false, mensaje: 'Failed to fetch' };

/** Servidor de mentira: cada pedido queda en vuelo hasta que el test lo contesta. */
function armar(over: Partial<DepsRegistroPush> = {}) {
  let marca = false;
  let enServidor = false;
  const pedidos: string[] = [];
  const enVuelo: ((r: ResultadoRpc) => void)[] = [];
  const pedir = (op: 'alta' | 'baja') => new Promise<ResultadoRpc>(resolver => {
    pedidos.push(op);
    enVuelo.push(r => {
      if (r.ok) enServidor = op === 'alta';
      resolver(r);
    });
  });
  const deps: DepsRegistroPush = {
    relayConfigurado: () => true,
    haySesionDeApp: () => true,
    sesionCargada: () => true,
    permiso: async () => true,
    tokenExpo: async () => 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]',
    topics: async () => ['1'.repeat(64)],
    idioma: () => 'es',
    secreto: async () => 's'.repeat(64),
    registrar: () => pedir('alta'),
    desregistrar: () => pedir('baja'),
    ahora: Date.now,
    hayRegistro: { leer: () => marca, escribir: b => { marca = b; } },
    ...over,
  };
  const pasar = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
  return {
    deps,
    reg: crearRegistradorPush(deps),
    pedidos,
    pasar,
    async contestar(r: ResultadoRpc = OK, cual = 0) { enVuelo.splice(cual, 1)[0]!(r); await pasar(); },
    marca: () => marca,
    apagarEnServidor: () => { enServidor = false; },
    enServidor: () => enServidor,
  };
}

async function registrado(t: ReturnType<typeof armar>) {
  void t.reg.sincronizar();
  await t.pasar();
  await t.contestar();
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe('baja y alta en fila', () => {
  it('cerrar sesión con el primer alta en vuelo: la baja sale después y la deshace', async () => {
    const t = armar();
    void t.reg.sincronizar();
    await t.pasar();

    void t.reg.darDeBaja();
    await t.pasar();
    expect(t.pedidos).toEqual(['alta']); // la baja espera su turno

    await t.contestar();
    await t.contestar();

    expect(t.pedidos).toEqual(['alta', 'baja']);
    expect(t.enServidor()).toBe(false);
    expect(t.marca()).toBe(false);
  });

  it('cambio de cuenta con la baja en vuelo: el alta del que entra sale después', async () => {
    const t = armar();
    await registrado(t);
    void t.reg.darDeBaja();
    await t.pasar();

    void t.reg.sincronizar(); // ya entró la otra cuenta
    await t.pasar();
    expect(t.pedidos).toEqual(['alta', 'baja']);

    await t.contestar();
    await t.contestar();

    expect(t.pedidos).toEqual(['alta', 'baja', 'alta']);
    expect(t.enServidor()).toBe(true);
    expect(t.marca()).toBe(true);
  });

  it('la baja falla por red y entra otra cuenta: queda registrada y nada la borra', async () => {
    const t = armar();
    await registrado(t);
    void t.reg.darDeBaja();
    await t.pasar();
    void t.reg.sincronizar();

    await t.contestar(SIN_RED);
    await t.pasar(400);
    await t.contestar(SIN_RED);
    await t.pasar(1_200);
    await t.contestar(SIN_RED);
    await t.contestar();
    await t.pasar(HORA);

    expect(t.pedidos).toEqual(['alta', 'baja', 'baja', 'baja', 'alta']);
    expect(t.enServidor()).toBe(true);
    expect(t.marca()).toBe(true);
  });
});

describe('una cadena trabada', () => {
  it('no deja colgado el cierre de sesión si Expo no contesta', async () => {
    let cuelga = false;
    const t = armar();
    await registrado(t);
    Object.assign(t.deps, { tokenExpo: () => (cuelga ? new Promise(() => {}) : Promise.resolve('x')) });
    cuelga = true;
    void t.reg.sincronizar();
    await t.pasar();

    let termino = false;
    void t.reg.darDeBaja().then(() => { termino = true; });
    await t.pasar();
    await t.contestar(); // la baja no espera al paso trabado
    expect(t.enServidor()).toBe(false);
    await t.pasar(20_000);

    expect(t.pedidos).toEqual(['alta', 'baja']);
    expect(termino).toBe(true);
    expect(t.marca()).toBe(false);
  });

  it('un alta sin respuesta suelta el turno, y si llega tarde se vuelve a dar de baja', async () => {
    let hayUsuario = true;
    const t = armar({ haySesionDeApp: () => hayUsuario });
    void t.reg.sincronizar();
    await t.pasar();
    void t.reg.darDeBaja();
    hayUsuario = false;
    await t.pasar(20_000); // el alta vence; sin marca no había nada que bajar

    await t.contestar(); // …pero el servidor sí la había tomado
    await t.pasar(2_100);
    await t.contestar();

    expect(t.pedidos).toEqual(['alta', 'baja']);
    expect(t.enServidor()).toBe(false);
    expect(t.marca()).toBe(false);
  });

  it('una baja vencida que contesta con el alta nueva en vuelo también la re-declara', async () => {
    const t = armar();
    await registrado(t);
    void t.reg.darDeBaja();
    await t.pasar(15_000 + 400);
    await t.contestar(OK, 1);
    void t.reg.sincronizar(); // el alta de la otra cuenta queda en vuelo
    await t.pasar();

    await t.contestar(); // la baja vieja: el servidor la aplica después del alta…
    await t.contestar(); // …que contesta que salió bien
    t.apagarEnServidor();
    await t.pasar(2_100);
    await t.contestar();

    expect(t.pedidos).toEqual(['alta', 'baja', 'baja', 'alta', 'alta']);
    expect(t.enServidor()).toBe(true);
  });

  it('una baja que contesta tarde, después del alta nueva, hace re-declarar', async () => {
    const t = armar();
    await registrado(t);
    void t.reg.darDeBaja();
    await t.pasar(15_000 + 400); // la primera baja vence y sale el reintento
    await t.contestar(OK, 1);
    void t.reg.sincronizar(); // entra otra cuenta
    await t.pasar();
    await t.contestar(OK, 1);

    await t.contestar(); // recién ahora contesta la primera: borró al nuevo
    expect(t.enServidor()).toBe(false);
    await t.pasar(2_100);
    await t.contestar();

    expect(t.pedidos).toEqual(['alta', 'baja', 'baja', 'alta', 'alta']);
    expect(t.enServidor()).toBe(true);
  });
});

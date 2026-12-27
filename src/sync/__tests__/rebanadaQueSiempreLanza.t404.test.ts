/**
 * T-404: una rebanada que siempre lanza al aplicarse se da por perdida a los
 * tres intentos; esa cuenta tiene que sobrevivir a cerrar la app, o quien abre
 * y cierra no llega nunca y el grupo queda trabado.
 */
import {
  en, ID, G, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar,
} from '@/src/test-utils/mundo/gente';
import { M, relayMock } from '@/src/test-utils/mundo/buzon';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { publishNow } from '@/src/sync/motor/relayEngine';
import { readCursor, writeCursor } from '@/src/sync/motor/cursor';
import { marcarConTopic, estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { olvidarFallosDeAplicacion } from '@/src/sync/nucleo/drainFailures';
import { sealEnvelope, deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { signEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { generateIdentity } from '@/src/sync/invitaciones/groupInvite';
import { groupKeyBytes, useGroupKeyStore } from '@/src/store/groupKeyStore';
import { listErrors, clearErrors } from '@/src/services/errorLog';
import { anotarFalla, olvidarFalla, retomarLoAbandonado } from '@/src/sync/motor/fallosPersistidos';
import * as acotado from '@/src/sync/adaptadores/hushsplit/aplicarAcotado';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped } from '@/src/store/userScope';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => require('@/src/test-utils/mundo/buzon').relayMock);
jest.mock('@/src/sync/sesion/relaySession', () => require('@/src/test-utils/mundo/dobles').relaySession);
jest.mock('@/src/services/notifications', () => require('@/src/test-utils/mundo/dobles').notifications());
jest.mock('@/src/sync/motor/relayQueue', () => require('@/src/test-utils/mundo/dobles').relayQueue);
jest.mock('@/src/constants/version', () => ({ APP_VERSION: '1.1.0' }));
jest.mock('@/src/sync/adaptadores/hushsplit/aplicarAcotado', () => {
  const real = jest.requireActual('@/src/sync/adaptadores/hushsplit/aplicarAcotado');
  return { ...real, aplicarDeltaAcotado: jest.fn(real.aplicarDeltaAcotado) };
});

const anotadas = () => Object.keys(JSON.parse(readScoped(createSecureStorage('groupkeys'), 'apply_failed_v1') ?? '{}'));

const HORA = 3600e3;
const ahoraReal = Date.now.bind(Date);
let reloj = 0;
beforeEach(() => {
  reloj = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + reloj);
  (jest.requireMock('@/src/constants/version') as { APP_VERSION: string }).APP_VERSION = '1.1.0';
  empezar();
});
afterEach(() => { parar(); jest.restoreAllMocks(); });

/** Sobre firmado y cifrado con la clave del grupo cuyo contenido tira al aplicarse. */
async function meterRebanadaRota(): Promise<void> {
  en('A');
  const key = groupKeyBytes(G)!;
  const topic = await deriveTopic(key, useGroupKeyStore.getState().getKey(G)!.epoch);
  const json = JSON.stringify({ version: 1, fromUserId: 'x', timestamp: 0, groups: [], expenses: [null], payments: [], users: [] });
  await relayMock.sendEnvelope(topic, signEnvelope(sealEnvelope(key, json), generateIdentity().privateKey), 'otro-aparato', true, 'rota');
}

/** A y B comparten el grupo; después llega la rota y detrás un gasto de A. */
async function trabado(): Promise<string> {
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); en('B'); await abrir();
  await meterRebanadaRota();
  en('A'); const despues = gasto(); await publishNow(G);
  return despues;
}

/** Una apertura corta: la app arranca, lee una vez y se cierra. */
async function aperturaCorta(separacion = HORA): Promise<void> {
  reloj += separacion;
  en('B'); olvidarFallosDeAplicacion();
  await drainNow(G);
}

it('tres aperturas separadas la dan por perdida: entra lo de atrás y se vuelve a publicar', async () => {
  const despues = await trabado();
  en('B'); M.fetchFail = 1; await marcarConTopic([G]); M.fetchFail = 0;
  for (let i = 0; i < 3; i++) await aperturaCorta();
  expect(gastos()).toContain(despues);
  expect(estaPendienteDeDrenaje(G)).toBe(false);
});

it('tres aperturas seguidas en un minuto no queman el cupo', async () => {
  const despues = await trabado();
  for (let i = 0; i < 3; i++) await aperturaCorta(20e3);
  expect(gastos()).not.toContain(despues);
  await aperturaCorta();
  await aperturaCorta();
  expect(gastos()).toContain(despues);
});

it('deja rastro de lo abandonado, sin el contenido', async () => {
  await trabado(); en('B'); clearErrors();
  for (let i = 0; i < 3; i++) await aperturaCorta();
  const rastro = listErrors().filter(e => e.message.startsWith('sync.apply_abandonado'));
  expect(rastro).toHaveLength(1);
  expect(rastro[0]!.message).toMatch(/^sync\.apply_abandonado topic=\w{8} seq=\d+ version=1\.1\.0$/);
});

const actualizar = (v = '1.2.0') => {
  (jest.requireMock('@/src/constants/version') as { APP_VERSION: string }).APP_VERSION = v;
};
const lineas = (cual: string) => listErrors().filter(e => e.message.startsWith(`sync.apply_${cual}`)).length;
const lleno = () => Promise.reject(new Error('disco lleno'));
const aplicar = jest.mocked(acotado.aplicarDeltaAcotado);

async function topicDelGrupo(): Promise<string> {
  return deriveTopic(groupKeyBytes(G)!, useGroupKeyStore.getState().getKey(G)!.epoch);
}

it('una versión nueva le da a lo abandonado un solo intento: el grupo no se vuelve a trabar', async () => {
  await trabado();
  en('B'); M.fetchFail = 1; await marcarConTopic([G]); M.fetchFail = 0;
  for (let i = 0; i < 3; i++) await aperturaCorta();
  en('A'); const nuevo = gasto(); await publishNow(G);
  actualizar();
  en('B'); clearErrors(); await marcarConTopic([G]);
  await aperturaCorta(0);
  expect([lineas('failed'), lineas('abandonado')]).toEqual([1, 1]);
  expect(gastos()).toContain(nuevo);
  expect(estaPendienteDeDrenaje(G)).toBe(false);
  // El cursor se rebobina una sola vez por versión.
  clearErrors();
  await aperturaCorta(); await aperturaCorta();
  expect(lineas('failed')).toBe(0);
});

/** Un gasto sano que el disco lleno hace abandonar con la versión vieja. */
async function abandonadoPorDiscoLleno(): Promise<string> {
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); en('B'); await abrir();
  en('A'); const despues = gasto(); await publishNow(G);
  for (let i = 0; i < 3; i++) { aplicar.mockImplementationOnce(lleno); await aperturaCorta(); }
  expect(gastos()).not.toContain(despues);
  return despues;
}

it.each([['con señal', 0], ['aunque la primera apertura sea sin señal', 1]])(
  'lo que la versión nueva sabe leer llega, %s',
  async (_caso, sinSenial) => {
    const despues = await abandonadoPorDiscoLleno();
    actualizar();
    M.fetchFail = sinSenial; await aperturaCorta(); M.fetchFail = 0;
    await aperturaCorta();
    expect(gastos()).toContain(despues);
    expect(anotadas()).toEqual([]);
  },
);

it('abandonada en una sesión, al reabrir no vuelve a tener cupo', () => {
  en('B'); olvidarFallosDeAplicacion();
  for (let i = 0; i < 3; i++) anotarFalla('t', 1, new Error('x'));
  olvidarFallosDeAplicacion();
  expect(anotarFalla('t', 1, new Error('x'))).toBe(true);
});

it('con el reloj atrasado las aperturas siguen contando', () => {
  en('B');
  const veces = [0, -HORA, -2 * HORA].map(desvio => {
    reloj = desvio; olvidarFallosDeAplicacion();
    return anotarFalla('t', 1, new Error('x'));
  });
  expect(veces).toEqual([false, false, true]);
});

it('rebobinar no adelanta el cursor ni toca lo de otro grupo', async () => {
  await trabado(); en('B');
  const topic = await topicDelGrupo();
  olvidarFallosDeAplicacion();
  for (let i = 0; i < 3; i++) { anotarFalla(topic, 999, new Error('x')); anotarFalla('otro', 1, new Error('x')); }
  writeCursor(topic, 2);
  actualizar();
  M.fetchFail = 1; await drainNow(G); M.fetchFail = 0;
  expect(readCursor(topic)).toBe(2);
  const rebobinar = jest.fn();
  expect(retomarLoAbandonado('sin-nada', rebobinar)).toBe(Infinity);
  expect(rebobinar).not.toHaveBeenCalled();
  expect(retomarLoAbandonado('otro', rebobinar)).toBe(0);
  // Aunque esa rebanada ya no esté en el buzón.
  expect(retomarLoAbandonado('otro', rebobinar)).toBe(Infinity);
  expect(anotadas()).toContain('otro:1');
});

it('una retenida que al reaplicar siempre lanza se abandona sumando aperturas', async () => {
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); en('B'); await abrir();
  en('A'); gasto(); await publishNow(G);
  en('B');
  const topic = await topicDelGrupo();
  const seq = M.box.find(e => e.topic === topic && e.seq > readCursor(topic) && e.sender.endsWith(ID.A!))!.seq;
  const real = jest.requireActual('@/src/sync/adaptadores/hushsplit/aplicarAcotado').aplicarDeltaAcotado;
  // La primera rebanada de la tanda queda retenida y lanza al reaplicarse.
  let retenida: string | undefined;
  let vueltas = 0;
  aplicar.mockImplementation((...a) => {
    const d = JSON.stringify(a[2]);
    retenida ??= d;
    if (d !== retenida) return real(...a);
    return vueltas++ % 2 === 0 ? Promise.resolve({ porDependencia: 1 } as never) : lleno();
  });
  for (let i = 0; i < 2; i++) await aperturaCorta();
  expect(readCursor(topic)).toBeLessThan(seq);
  await aperturaCorta();
  expect(readCursor(topic)).toBeGreaterThanOrEqual(seq);
  aplicar.mockImplementation(real);
});

it('una falla pasajera no deja nada anotado una vez que aplica', async () => {
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); en('B'); await abrir();
  en('A'); const despues = gasto(); await publishNow(G);
  // El disco está lleno dos aperturas y después vuelve.
  aplicar.mockImplementationOnce(lleno).mockImplementationOnce(lleno);
  for (let i = 0; i < 2; i++) await aperturaCorta();
  expect(anotadas()).toHaveLength(1);
  await aperturaCorta();
  expect(anotadas()).toEqual([]);
  expect(gastos()).toContain(despues);
});

it('lo que falló y al reaplicarse entra no queda anotado', async () => {
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); en('B'); await abrir();
  en('A'); gasto(); await publishNow(G);
  const real = jest.requireActual('@/src/sync/adaptadores/hushsplit/aplicarAcotado').aplicarDeltaAcotado;
  aplicar.mockImplementationOnce(lleno);
  await aperturaCorta();
  expect(anotadas()).toHaveLength(1);
  aplicar.mockResolvedValueOnce({ porDependencia: 1 } as never).mockImplementation(real);
  await aperturaCorta();
  expect(anotadas()).toEqual([]);
});

it('lo anotado tiene techo', () => {
  en('B');
  for (let seq = 1; seq <= 80; seq++) anotarFalla('t', seq, new Error('x'));
  expect(anotadas()).toHaveLength(50);
  olvidarFalla('t', 80);
  expect(anotadas()).toHaveLength(49);
});

it('dentro de una misma sesión sigue siendo a los tres intentos', () => {
  en('B'); olvidarFallosDeAplicacion();
  expect([1, 2, 3].map(() => anotarFalla('t', 1, new Error('x')))).toEqual([false, false, true]);
});

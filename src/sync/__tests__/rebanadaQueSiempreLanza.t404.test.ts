/**
 * T-404: una rebanada que siempre lanza al aplicarse se da por perdida a los
 * tres intentos; esa cuenta tiene que sobrevivir a cerrar la app, o quien abre
 * y cierra no llega nunca y el grupo queda trabado.
 */
import {
  en, G, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar,
} from '@/src/test-utils/mundo/gente';
import { M, relayMock } from '@/src/test-utils/mundo/buzon';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { publishNow } from '@/src/sync/motor/relayEngine';
import { marcarConTopic, estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { olvidarFallosDeAplicacion } from '@/src/sync/nucleo/drainFailures';
import { sealEnvelope, deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { signEnvelope } from '@/src/sync/nucleo/envelopeSign';
import { generateIdentity } from '@/src/sync/invitaciones/groupInvite';
import { groupKeyBytes, useGroupKeyStore } from '@/src/store/groupKeyStore';
import { listErrors, clearErrors } from '@/src/services/errorLog';
import { anotarFalla, olvidarFalla } from '@/src/sync/motor/fallosPersistidos';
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
  await trabado(); clearErrors();
  for (let i = 0; i < 3; i++) await aperturaCorta();
  const rastro = listErrors().filter(e => e.message.startsWith('sync.apply_abandonado'));
  expect(rastro).toHaveLength(1);
  expect(rastro[0]!.message).toMatch(/^sync\.apply_abandonado topic=\w{8} seq=\d+ version=1\.1\.0$/);
});

it('una versión nueva vuelve a intentar lo que la anterior dio por perdido', async () => {
  await trabado();
  for (let i = 0; i < 3; i++) await aperturaCorta();
  clearErrors();
  await aperturaCorta();
  expect(listErrors().some(e => e.message.startsWith('sync.apply_failed'))).toBe(false);
  (jest.requireMock('@/src/constants/version') as { APP_VERSION: string }).APP_VERSION = '1.2.0';
  await aperturaCorta();
  expect(listErrors().some(e => e.message.startsWith('sync.apply_failed'))).toBe(true);
});

it('una falla pasajera no deja nada anotado una vez que aplica', async () => {
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); en('B'); await abrir();
  en('A'); const despues = gasto(); await publishNow(G);
  // El disco está lleno dos aperturas y después vuelve.
  const lleno = () => Promise.reject(new Error('disco lleno'));
  jest.mocked(acotado.aplicarDeltaAcotado).mockImplementationOnce(lleno).mockImplementationOnce(lleno);
  for (let i = 0; i < 2; i++) await aperturaCorta();
  expect(anotadas()).toHaveLength(1);
  await aperturaCorta();
  expect(anotadas()).toEqual([]);
  expect(gastos()).toContain(despues);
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

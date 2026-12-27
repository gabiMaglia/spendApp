/**
 * T-394: la llegada pendiente de quien volvieron a sumar se descarta si lo
 * expulsan otra vez. Se mira qué baja su teléfono.
 */
import {
  en, ID, G, miembro, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar, esperarCola,
} from '@/src/test-utils/mundo/gente';
import { M } from '@/src/test-utils/mundo/buzon';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { publishNow } from '@/src/sync/motor/agendaDePublicacion';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { syncedNow } from '@/src/utils/syncedClock';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => require('@/src/test-utils/mundo/buzon').relayMock);
jest.mock('@/src/sync/sesion/relaySession', () => require('@/src/test-utils/mundo/dobles').relaySession);
jest.mock('@/src/services/notifications', () => require('@/src/test-utils/mundo/dobles').notifications());
jest.mock('@/src/sync/motor/relayQueue', () => require('@/src/test-utils/mundo/dobles').relayQueue);

const ahoraReal = Date.now.bind(Date);
let reloj = 0;
beforeEach(() => {
  reloj = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + reloj);
  empezar();
});
afterEach(() => { parar(); jest.restoreAllMocks(); });

const pasa = () => { reloj += 7 * 3600e3; };
const abre = async (x: string) => { pasa(); en(x); await abrir(); };

async function aExpulsaAB(): Promise<void> {
  pasa(); en('A');
  expect(expulsar(G, ID.B!, syncedNow())).toBe('ok');
  await publishNow(G); await esperarCola();
}

async function aCarga(): Promise<string> {
  pasa(); en('A');
  const desc = gasto();
  await publishNow(G); await esperarCola();
  return desc;
}

/** B entra, lo expulsan y se entera. */
async function bExpulsado(): Promise<void> {
  crearGrupo(); contactos('A', 'B'); contactos('A', 'C'); en('A'); gasto(); await abrir();
  await sumarPorContacto('C'); await abre('C');
  en('A'); await sumarPorContacto('B'); await abre('B');
  await aExpulsaAB(); await abre('B');
  expect(miembro('B')).toBe(false);
}

it('sumado y expulsado otra vez antes de abrir: no baja lo posterior, y un alta nueva trae todo', async () => {
  await bExpulsado();
  pasa(); en('A'); await sumarPorContacto('B');
  await aExpulsaAB();
  await abre('B');

  const posterior = await aCarga();
  await abre('B');
  expect(gastos()).not.toContain(posterior);
  expect(miembro('B')).toBe(false);

  pasa(); en('A'); await sumarPorContacto('B');
  await abre('B');
  expect(miembro('B')).toBe(true);
  expect(gastos()).toContain(posterior);
  await abre('C');
  expect(miembro('B')).toBe(true);
});

it('expulsado y vuelto a sumar, con el alta todavía sin leer: la llegada no se descarta', async () => {
  M.sinCompactar = true;
  await bExpulsado();
  pasa(); en('A'); await sumarPorContacto('B');
  await aExpulsaAB();
  // Hasta acá llega la primera lectura de B: la segunda baja, sin el alta que sigue.
  const corte = M.seq;
  pasa(); en('A'); await sumarPorContacto('B');
  M.corte = corte;
  await abre('B');
  expect(miembro('B')).toBe(false);
  M.corte = 0;
  await abre('B');
  expect(miembro('B')).toBe(true);
});

it('una clave reenviada antes de expulsarlo y leída después no deja nada anotado', async () => {
  crearGrupo(); contactos('A', 'B'); en('A'); gasto(); await abrir();
  await sumarPorContacto('B'); await abre('B');
  await abre('A'); // reenvía la clave; B no lo lee hasta después
  await aExpulsaAB();
  // La baja llega primero (tiempo real) y la clave vieja en la lectura de contactos.
  pasa(); en('B'); await drainNow(G);
  expect(miembro('B')).toBe(false);
  await abre('B');

  const posterior = await aCarga();
  await abre('B');
  expect(gastos()).not.toContain(posterior);
});

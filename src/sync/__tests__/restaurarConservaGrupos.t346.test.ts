/**
 * T-346: lo que un grupo posterior al respaldo tenía sin enviar sale igual
 * después de restaurar. Se mira lo que recibe la otra persona.
 */
import {
  en, G, gastos, miembro, grupo, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar,
} from '@/src/test-utils/mundo/gente';
import { M } from '@/src/test-utils/mundo/buzon';
import { buildBackup, serializeBackup, parseBackup, applyBackup } from '@/src/services/backup';
import { publishNow } from '@/src/sync/motor/relayEngine';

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

const abre = async (x: string) => { reloj += 7 * 3600e3; en(x); await abrir(); };
const sinRed = () => { M.sendFail = 1; M.fetchFail = 1; };
const vuelveLaRed = () => { M.sendFail = 0; M.fetchFail = 0; };

it('un gasto cargado sin red en un grupo posterior al respaldo sale', async () => {
  en('B'); const archivo = serializeBackup(buildBackup());
  crearGrupo(); contactos('A', 'B'); en('A'); await abrir();
  await sumarPorContacto('B'); await abre('B');
  sinRed(); en('B'); const deB = gasto(); await publishNow(G);
  vuelveLaRed();

  en('B'); applyBackup(parseBackup(archivo));
  await abre('B'); await abre('A');

  expect(gastos()).toContain(deB);
});

it('la clave de un grupo creado después del respaldo, que no llegó a salir, sale', async () => {
  en('A'); const archivo = serializeBackup(buildBackup());
  crearGrupo(); contactos('A', 'B'); en('A'); gasto();
  sinRed(); await sumarPorContacto('B');
  vuelveLaRed();

  en('A'); applyBackup(parseBackup(archivo));
  // Dos vueltas: la publicación que destraba la clave puede terminar después.
  await abre('A'); reloj += 7 * 3600e3; await abrir(false);
  await abre('B');

  expect(miembro('B')).toBe(true);
  expect(grupo()).toBeDefined();
});

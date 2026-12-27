/**
 * T-392: el perfil de quien ya no está se retiene por dependencia en cada
 * lectura. Con la app arrancando en frío (contadores en cero), eso no puede
 * trabar lo que este teléfono tiene por publicar. Se mira lo que ve la otra
 * persona.
 */
import {
  en, ID, G, grupo, miembro, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar,
} from '@/src/test-utils/mundo/gente';
import { M } from '@/src/test-utils/mundo/buzon';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { publishNow } from '@/src/sync/motor/relayEngine';
import { marcarConTopic, estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { salidasPendientes } from '@/src/sync/motor/publicacionPendiente';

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

async function abre(x: string, veces = 1): Promise<void> {
  for (let i = 0; i < veces; i++) { reloj += 7 * 3600e3; en(x); await abrir(); }
}

/** A, B y C publicaron su perfil; C se fue y los otros dos ya lo saben. */
async function cSeFue(): Promise<void> {
  // El estado con su perfil sigue en el buzón, como el que dejó otro aparato.
  M.sinCompactar = true;
  crearGrupo(); contactos('A', 'B'); contactos('A', 'C'); en('A'); gasto(); await abrir();
  await sumarPorContacto('B'); await abre('B');
  en('A'); await sumarPorContacto('C'); await abre('C'); en('C'); gasto(); await publishNow(G);
  await abre('A'); await abre('B');
  en('C'); await salirDelGrupo(G, ID.C!);
  await abre('A'); await abre('B');
}

async function sinSenialYMarcado(x: string): Promise<void> {
  en(x);
  M.sendFail = 1; M.fetchFail = 1;
  await marcarConTopic([G]);
}
const vuelveLaRed = () => { M.sendFail = 0; M.fetchFail = 0; };

it('quien sigue adentro publica lo suyo, sin revivir lo borrado mientras tanto', async () => {
  await cSeFue();
  en('A'); const borrado = gasto(); await publishNow(G); await abre('B');
  await sinSenialYMarcado('B');
  const deB = gasto();
  vuelveLaRed();
  en('A');
  const id = useExpenseStore.getState().expenses.find(e => e.description === borrado)!.id;
  expect(useExpenseStore.getState().updateExpense(id, { isDeleted: true, deletedById: ID.A! })).toBe(true);
  await publishNow(G);
  await abre('B', 3);
  expect(estaPendienteDeDrenaje(G)).toBe(false);
  await abre('A');
  expect(gastos()).toContain(deB);
  expect(useExpenseStore.getState().expenses.find(e => e.id === id)!.isDeleted).toBe(true);
});

it.each(['B', 'C'])('%s sale con el grupo pendiente: el otro deja de verlo', async quien => {
  await cSeFue();
  if (quien === 'C') { en('A'); await sumarPorContacto('C'); await abre('C'); }
  await sinSenialYMarcado(quien);
  await salirDelGrupo(G, ID[quien]!);
  vuelveLaRed();
  await abre(quien, 3);
  expect(salidasPendientes()).toEqual([]);
  await abre('A');
  expect(miembro(quien)).toBe(false);
});

it('borrar el grupo pendiente de leer: al otro se le borra', async () => {
  await cSeFue();
  await sinSenialYMarcado('B');
  useGroupStore.getState().deleteGroup(G);
  await publishNow(G);
  vuelveLaRed();
  await abre('B', 3);
  await abre('A');
  expect(grupo()?.isDeleted).toBe(true);
});

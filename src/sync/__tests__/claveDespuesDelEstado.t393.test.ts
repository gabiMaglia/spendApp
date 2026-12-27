/**
 * T-393: la clave sale recién cuando el estado donde la persona figura está
 * publicado. Se mira lo que ve quien la recibe.
 */
import {
  en, ID, G, grupo, miembro, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar,
  esperarCola,
} from '@/src/test-utils/mundo/gente';
import { M } from '@/src/test-utils/mundo/buzon';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { announceGroupToContacts } from '@/src/sync/motor/relayEngine';
import { marcarConTopic } from '@/src/sync/motor/pendingDrain';
import { createInvite } from '@/src/sync/invitaciones/groupInvite';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { saveInvite, ensureIdentity } from '@/src/store/identityStore';
import { conAlta } from '@/src/algorithms/roster';
import { useGroupStore } from '@/src/store/groupStore';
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

const tieneClave = () => Boolean(useGroupKeyStore.getState().getKey(G));
const pasa = () => { reloj += 7 * 3600e3; };

async function cSalioYAVuelveASumarSinPoderPublicar(): Promise<void> {
  crearGrupo(); contactos('A', 'C'); en('A'); gasto(); await abrir();
  await sumarPorContacto('C'); en('C'); await abrir();
  await salirDelGrupo(G, ID.C!);
  pasa(); en('A'); await abrir(); expect(miembro('C')).toBe(false);
  pasa(); gasto(); M.sinEstado = true;
  await sumarPorContacto('C');
}

function cVeElGrupo(): void {
  expect(tieneClave()).toBe(true);
  expect(miembro('C')).toBe(true);
  expect(gastos()).toHaveLength(2);
}

it('salió y la vuelven a sumar: sin publicar no recibe nada, y al publicar le llega sin reiniciar', async () => {
  await cSalioYAVuelveASumarSinPoderPublicar();
  pasa(); en('C'); await abrir();
  expect(tieneClave()).toBe(false);
  M.sinEstado = false;
  pasa(); en('A'); await abrir(false);
  pasa(); en('C'); await abrir();
  cVeElGrupo();
});

it('la app de quien suma se cierra antes de poder publicar: al abrirla sale', async () => {
  await cSalioYAVuelveASumarSinPoderPublicar();
  M.sinEstado = false;
  pasa(); en('B'); en('A'); await abrir(true);
  pasa(); en('C'); await abrir();
  cVeElGrupo();
});

async function aSumaACSinPoderPublicar(): Promise<void> {
  crearGrupo(); contactos('A', 'C'); en('A'); gasto(); await abrir();
  M.sinEstado = true;
  useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo()!, ID.C!, syncedNow()).miembros });
  expect(await announceGroupToContacts(G)).toBe(0);
  await esperarCola();
}

async function cLeLlegaCuandoSale(): Promise<void> {
  pasa(); en('C'); await abrir();
  expect(tieneClave()).toBe(false);
  M.sinEstado = false; M.fetchFail = 0;
  // Dos vueltas: la publicación que destraba la lectura puede terminar después.
  pasa(); en('A'); await abrir(false); pasa(); await abrir(false);
  pasa(); en('C'); await abrir();
  expect(miembro('C')).toBe(true);
}

it('el reenvío del arranque tampoco adelanta la clave a un estado sin publicar', async () => {
  await aSumaACSinPoderPublicar();
  pasa(); en('A'); await abrir(true);
  await cLeLlegaCuandoSale();
});

it('cierre antes de llegar a publicar (la lectura no terminó): la clave espera y después sale', async () => {
  crearGrupo(); contactos('A', 'C'); en('A'); gasto(); await abrir();
  useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo()!, ID.C!, syncedNow()).miembros });
  await marcarConTopic([G]);
  M.fetchFail = 1; M.sinEstado = true;
  expect(await announceGroupToContacts(G)).toBe(0);
  pasa(); await abrir(true);
  await cLeLlegaCuandoSale();
});

it('alta nueva: anunciar con la publicación fallando no manda la clave', async () => {
  crearGrupo(); contactos('A', 'C'); en('A'); gasto(); await abrir();
  M.sinEstado = true;
  useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo()!, ID.C!, syncedNow()).miembros });
  expect(await announceGroupToContacts(G)).toBe(0);
  await esperarCola();
  en('C'); await abrir();
  expect(tieneClave()).toBe(false);
});

it('por link: la entrega espera a que el estado esté publicado', async () => {
  crearGrupo(); en('A'); gasto(); await abrir();
  const invite = createInvite(G, 'Viaje', ensureIdentity().publicKey);
  saveInvite(invite);
  en('C');
  await publishClaim(invite, 'dev_C');
  pasa(); en('A'); M.sinEstado = true; gasto();
  await processInvite(invite, 'dev_A');
  en('C');
  expect(await processInvite(invite, 'dev_C')).toEqual([]);
  M.sinEstado = false;
  pasa(); en('A'); await abrir(false); await abrir(false);
  pasa(); en('C'); await abrir(); await abrir();
  cVeElGrupo();
});

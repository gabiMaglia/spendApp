/**
 * T-392: salir de un grupo, o borrarlo, con el grupo pendiente de leer. Se mira
 * lo que ve LA OTRA persona.
 */
import {
  en, ID, G, grupo, miembro, gastos, crearGrupo, contactos, gasto, sumarPorContacto, abrir, parar, empezar,
} from '@/src/test-utils/mundo/gente';
import { M, relayMock } from '@/src/test-utils/mundo/buzon';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { createInvite } from '@/src/sync/invitaciones/groupInvite';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { saveInvite, ensureIdentity } from '@/src/store/identityStore';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { useGroupStore } from '@/src/store/groupStore';
import { publishNow, syncableGroupIds } from '@/src/sync/motor/relayEngine';
import { marcarConTopic, estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { salidasPendientes, estaPublicacionPendiente } from '@/src/sync/motor/publicacionPendiente';
import { announce } from '@/src/services/notifications';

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

async function abrirVariasVeces(x: string, veces = 3): Promise<void> {
  for (let i = 0; i < veces; i++) { reloj += 7 * 3600e3; en(x); await abrir(); }
}

/** C adentro y al día, sin señal, con el grupo marcado para releer. */
async function cSinSenialYMarcado(): Promise<void> {
  crearGrupo(); contactos('A', 'C'); en('A'); gasto(); await abrir(); await sumarPorContacto('C');
  en('C'); await abrir(); expect(miembro('C')).toBe(true);
  M.sendFail = 1; M.fetchFail = 1;
  await marcarConTopic([G]);
}
const vuelveLaRed = () => { M.sendFail = 0; M.fetchFail = 0; };

it('salir: el otro deja de verlo como miembro', async () => {
  await cSinSenialYMarcado();
  await salirDelGrupo(G, ID.C!);
  en('A'); gasto(); // lo que pasa mientras tanto
  vuelveLaRed();
  await abrirVariasVeces('A', 1);
  en('C'); jest.mocked(announce).mockClear();
  await abrirVariasVeces('C');
  expect(grupo()).toBeUndefined();
  expect(salidasPendientes()).toEqual([]);
  expect(estaPublicacionPendiente(G)).toBe(false);
  // De un grupo del que ya salí no se avisa nada.
  expect(jest.mocked(announce).mock.calls.flatMap(c => c[0]).filter(x => 'groupId' in x && x.groupId === G)).toEqual([]);
  await abrirVariasVeces('A', 1);
  expect(miembro('C')).toBe(false);
});

it('borrar el grupo: al otro se le borra, y en el mío no reaparece', async () => {
  await cSinSenialYMarcado();
  useGroupStore.getState().deleteGroup(G);
  await publishNow(G);
  vuelveLaRed();
  await abrirVariasVeces('C');
  expect(grupo()?.isDeleted).toBe(true);
  expect(syncableGroupIds()).not.toContain(G);
  await abrirVariasVeces('A', 1);
  expect(grupo()?.isDeleted).toBe(true);
});

it('una vez que la salida sale, ese grupo no se vuelve a leer', async () => {
  await cSinSenialYMarcado();
  const topic = await deriveTopic(fromHex(useGroupKeyStore.getState().getKey(G)!.key), 1);
  await salirDelGrupo(G, ID.C!);
  vuelveLaRed();
  await abrirVariasVeces('C');
  const lecturas = jest.spyOn(relayMock, 'fetchSince');
  await abrirVariasVeces('C');
  expect(lecturas.mock.calls.filter(c => c[0] === topic)).toEqual([]);
});

it('salió trabado y entra con un link nuevo: el pedido sale y queda adentro', async () => {
  await cSinSenialYMarcado();
  await salirDelGrupo(G, ID.C!);
  vuelveLaRed();
  en('A');
  const invite = createInvite(G, 'Viaje', ensureIdentity().publicKey);
  saveInvite(invite);
  reloj += 60_000;
  en('C');
  expect(await publishClaim(invite, 'dev_C')).toBe(true);
  en('A'); await processInvite(invite, 'dev_A');
  en('C'); await processInvite(invite, 'dev_C'); await abrirVariasVeces('C', 2);
  expect(miembro('C')).toBe(true);
  await abrirVariasVeces('A', 1);
  expect(miembro('C')).toBe(true);
});

it('quien ya había quedado trabado se destraba al abrir', async () => {
  await cSinSenialYMarcado();
  await salirDelGrupo(G, ID.C!);
  vuelveLaRed();
  // Lo que dejó una 1.0.9: marcas puestas, copia sin purgar.
  expect([salidasPendientes(), estaPendienteDeDrenaje(G)]).toEqual([[G], true]);
  await abrirVariasVeces('C', 2);
  expect(grupo()).toBeUndefined();
  await abrirVariasVeces('A', 1);
  expect(miembro('C')).toBe(false);
});

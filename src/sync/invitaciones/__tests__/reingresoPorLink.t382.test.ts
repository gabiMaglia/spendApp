/**
 * T-382: a quien sacaron (o se fue) y vuelve con un link nuevo le tiene que
 * llegar el grupo. Se prueba hasta que lo VE, no hasta que lo admiten.
 */
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { reintentarPublicacionesPendientes, syncableGroupIds } from '@/src/sync/motor/agendaDePublicacion';
import { marcarPublicacionPendiente } from '@/src/sync/motor/publicacionPendiente';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { publishClaim, processInvite, processAllInvites } from '@/src/sync/invitaciones/inviteEngine';
import { createInvite, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { salirDelGrupo, completarSalidasPendientes } from '@/src/services/salirDelGrupo';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { ensureIdentity, saveInvite, listPendingJoins } from '@/src/store/identityStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { syncedNow } from '@/src/utils/syncedClock';
import {
  ANA, INVITADO, CLAVE, buzon, reiniciarTelefonos, tomar, entrar, grupo, asentarMarcas,
} from '@/src/test-utils/dosTelefonosDeContacto';

jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  scheduleNotificationAsync: async () => 'id',
}));
jest.mock('@/src/screens/auth/directorio', () => ({ probarOtroProveedor: async () => false }));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: async () => {} }));
jest.mock('@/src/services/push/bajaDePush', () => ({ bajarPushEnLaColaDeSesion: () => {} }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  startRelay: async () => {},
  reiniciarSyncPorCambioDeCuenta: () => {},
  schedulePublish: () => {},
  publishNow: (id: string) => jest.requireActual<typeof import('@/src/sync/motor/agendaDePublicacion')>('@/src/sync/motor/agendaDePublicacion').publishNow(id),
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = {
    red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0,
    caidos: new Set<string>(), pedidos: [] as string[],
    /** La lectura de ese topic se corta después de ese `seq`. */
    corte: undefined as { topic: string; seq: number } | undefined,
  };
  return {
    __buzon: buzon,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string) => {
      if (!buzon.red) return { ok: false, reason: 'network' };
      const seq = ++buzon.seq;
      buzon.sobres.set(topic, [...(buzon.sobres.get(topic) ?? []), { seq, payload }]);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number) => {
      buzon.pedidos.push(topic);
      const corte = buzon.corte?.topic === topic ? buzon.corte.seq : undefined;
      if (!buzon.red || buzon.caidos.has(topic) || (corte !== undefined && desde >= corte)) {
        return { ok: false, reason: 'network' };
      }
      const quedan = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      const envelopes = quedan.filter(s => corte === undefined || s.seq <= corte);
      return {
        ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde,
        ...(corte !== undefined ? { more: envelopes.length < quedan.length } : {}),
      };
    },
  };
});

const cortes = buzon as typeof buzon & { corte?: { topic: string; seq: number } };
let salto = 0;
const ahoraReal = Date.now.bind(Date);
beforeEach(() => {
  salto = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + salto);
  cortes.corte = undefined;
  reiniciarTelefonos();
});

const G = 'grupo-2';
const HORA = 60 * 60 * 1000;
const topicDelGrupo = () => deriveTopic(fromHex(CLAVE), 1);
const gasto = (id: string, quien: string) => ({
  id, groupId: G, description: id, amount: 100, currency: 'ARS',
  paidById: quien, splits: [{ userId: quien, amount: 100 }], splitMode: 'equal', category: 'food',
  date: 1, createdAt: 1, createdById: quien, updatedAt: syncedNow(), isDeleted: false,
}) as never;
const tiene = (id: string) => useExpenseStore.getState().expenses.some(e => e.id === id);

/** Lo que hace el arranque: invitaciones, grupos, llegadas, lo adoptado y lo sin publicar. */
async function abrirApp(quien: 'ana' | 'inv'): Promise<void> {
  tomar(quien);
  const adoptados = await processAllInvites(`d-${quien}`);
  for (const id of syncableGroupIds()) await drainNow(id);
  await drainContactsNow(async () => {});
  for (const id of adoptados) await drainNow(id);
  await completarSalidasPendientes();
  await reintentarPublicacionesPendientes();
  await asentarMarcas();
}

async function anaArma(): Promise<void> {
  tomar('ana');
  useGroupStore.getState().addGroup({
    id: G, name: 'Asado', memberIds: [ANA.id], miembros: { [ANA.id]: { estado: 'in', at: 1 } },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: G, key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
  await drainNow(G);
  await publishToGroup(G, ANA.id, 'd-ana');
}

function anaCreaLink(): GroupInvite {
  tomar('ana');
  const invite = createInvite(G, 'Asado', ensureIdentity().publicKey);
  saveInvite(invite);
  return invite;
}

/** Beto toca «Unirme» y Ana lo admite. Queda en la mano el teléfono de Beto. */
async function pideYLoAdmiten(invite: GroupInvite): Promise<void> {
  tomar('inv');
  entrar(INVITADO);
  expect(await publishClaim(invite, 'd-inv')).toBe(true);
  tomar('ana');
  await processInvite(invite, 'd-ana');
  expect(grupo().memberIds).toContain(INVITADO.id);
  tomar('inv');
}

/** La pantalla del link: canjea y, si entró, baja el grupo. */
async function canjea(invite: GroupInvite): Promise<string[]> {
  const adoptados = await processInvite(invite, 'd-inv');
  if (adoptados.length > 0) await drainNow(G);
  await asentarMarcas();
  return adoptados;
}

let tokenViejo: GroupInvite | undefined;

async function entraPorPrimeraVez(): Promise<GroupInvite> {
  await anaArma();
  const invite = anaCreaLink();
  tokenViejo = invite;
  await pideYLoAdmiten(invite);
  expect(await canjea(invite)).toEqual([G]);
  expect(grupo().memberIds).toContain(INVITADO.id);
  await abrirApp('inv');
  await abrirApp('ana');
  return invite;
}

async function anaLoSacaYCarga(): Promise<void> {
  tomar('ana');
  salto += 1000;
  expect(expulsar(G, INVITADO.id, syncedNow())).toBe('ok');
  useExpenseStore.getState().addExpense(gasto('mientras-afuera', ANA.id));
  await publishToGroup(G, ANA.id, 'd-ana');
}

async function expulsadoConLinkNuevo(): Promise<GroupInvite> {
  await entraPorPrimeraVez();
  await anaLoSacaYCarga();
  await abrirApp('inv');
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  return nuevo;
}

function veElGrupoCompleto(): void {
  expect(grupo().memberIds).toContain(INVITADO.id);
  expect(syncableGroupIds()).toContain(G);
  expect(tiene('mientras-afuera')).toBe(true);
}

it('expulsado: la pantalla dice que entró y ve lo cargado mientras estuvo afuera', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  expect(await canjea(nuevo)).toEqual([G]);
  veElGrupoCompleto();
  expect(listPendingJoins()).toHaveLength(0);
});

it('la app se cierra justo después de canjear: al abrirla lo ve', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  await processInvite(nuevo, 'd-inv');
  await abrirApp('inv');
  veElGrupoCompleto();
});

it('el motor canjea en el arranque, sin la pantalla', async () => {
  await expulsadoConLinkNuevo();
  await abrirApp('inv');
  veElGrupoCompleto();
});

it('la primera lectura falla: se reintenta sin reiniciar nada', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  buzon.caidos.add(await topicDelGrupo());
  await canjea(nuevo);
  await abrirApp('inv');
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  // Reingreso: no publica nada hasta haber leído el buzón entero (T-089).
  expect(estaPendienteDeDrenaje(G)).toBe(true);
  buzon.caidos.clear();
  salto += 7 * HORA;
  await drainContactsNow(async () => {});
  veElGrupoCompleto();
});

it('la lectura queda a medias, sin llegar al alta: se reintenta', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  const topic = await topicDelGrupo();
  cortes.corte = { topic, seq: buzon.sobres.get(topic)![0]!.seq };
  await canjea(nuevo);
  await abrirApp('inv');
  cortes.corte = undefined;
  salto += 7 * HORA;
  await drainContactsNow(async () => {});
  veElGrupoCompleto();
});

it('sin red al tocar el link: entra cuando vuelve', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  buzon.red = false;
  expect(await canjea(nuevo)).toEqual([]);
  await abrirApp('inv');
  buzon.red = true;
  await abrirApp('inv');
  veElGrupoCompleto();
});

it('no pierde lo que cargó sin internet antes de enterarse de la expulsión', async () => {
  await entraPorPrimeraVez();
  tomar('inv');
  useExpenseStore.getState().addExpense(gasto('sin-publicar', INVITADO.id));
  marcarPublicacionPendiente(G);
  await anaLoSacaYCarga();
  tomar('inv');
  await drainNow(G);
  salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  await canjea(nuevo);
  veElGrupoCompleto();
  await abrirApp('inv');
  expect(tiene('sin-publicar')).toBe(true);
  await abrirApp('ana');
  expect(tiene('sin-publicar')).toBe(true);
});

it.each([['con red', true], ['sin red, con la salida pendiente', false]])(
  'salió por su cuenta (%s) y vuelve con un link nuevo', async (_caso, conRed) => {
    await entraPorPrimeraVez();
    tomar('inv');
    salto += 1000;
    buzon.red = conRed;
    await salirDelGrupo(G, INVITADO.id);
    buzon.red = true;
    tomar('ana');
    useExpenseStore.getState().addExpense(gasto('mientras-afuera', ANA.id));
    await publishToGroup(G, ANA.id, 'd-ana');
    salto += 1000;
    const nuevo = anaCreaLink();
    await pideYLoAdmiten(nuevo);
    await canjea(nuevo);
    await abrirApp('inv');
    await abrirApp('inv');
    veElGrupoCompleto();
  },
);

it('salió y la primera lectura trae sólo lo de antes de volver: se reintenta', async () => {
  await entraPorPrimeraVez();
  tomar('inv');
  salto += 1000;
  await salirDelGrupo(G, INVITADO.id);
  const topic = await topicDelGrupo();
  const antesDeVolver = buzon.sobres.get(topic)!.at(-1)!.seq;
  tomar('ana');
  useExpenseStore.getState().addExpense(gasto('mientras-afuera', ANA.id));
  salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  cortes.corte = { topic, seq: antesDeVolver };
  await canjea(nuevo);
  await abrirApp('inv');
  cortes.corte = undefined;
  salto += 7 * HORA;
  await drainContactsNow(async () => {});
  veElGrupoCompleto();
});

it.each(['el nuevo', 'el primero'])('expulsado otra vez, y con %s link ya usado: no recibe nada', async cual => {
  await entraPorPrimeraVez();
  const primero = tokenViejo!;
  await anaLoSacaYCarga();
  await abrirApp('inv');
  salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  await canjea(nuevo);
  await abrirApp('inv');
  await anaLoSacaYCarga();
  await abrirApp('inv');
  salto += 7 * HORA;
  buzon.pedidos.length = 0;
  expect(await processInvite(cual === 'el nuevo' ? nuevo : primero, 'd-inv')).toEqual([]);
  await abrirApp('inv');
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  expect(buzon.pedidos).not.toContain(await topicDelGrupo());
});

it('expulsado sin link nuevo: nadie vuelve a leer su buzón', async () => {
  await entraPorPrimeraVez();
  await anaLoSacaYCarga();
  await abrirApp('inv');
  buzon.pedidos.length = 0;
  salto += 7 * HORA;
  await abrirApp('inv');
  expect(buzon.pedidos).not.toContain(await topicDelGrupo());
});

it('con otra clave local no se relee el grupo', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  useGroupKeyStore.setState({ keys: [{ ...useGroupKeyStore.getState().getKey(G)!, key: 'cd'.repeat(32) }] });
  expect(await processInvite(nuevo, 'd-inv')).toEqual([]);
  expect(createSecureStorage('groupkeys').getAllKeys().some(k => k.startsWith('group_arrivals')
    && createSecureStorage('groupkeys').getString(k) !== '{}')).toBe(false);
});

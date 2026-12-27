/**
 * T-382: cuánto dura la relectura anotada. La que B anota por su cuenta se
 * consume al leer hasta el final y seguir afuera; la de una entrega de A se
 * sigue reintentando.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import * as agenda from '@/src/sync/motor/agendaDePublicacion';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { anotarReenvios } from '@/src/sync/contactos/llegadas';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { deriveInviteTopic } from '@/src/sync/invitaciones/groupInvite';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { conAlta } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { ANA, INVITADO, buzon, tomar, entrar, grupo } from '@/src/test-utils/dosTelefonosDeContacto';
import {
  G, reloj, cortes, empezarReingreso, topicDelGrupo, tiene, gasto, abrirApp, anaCreaLink, pideYLoAdmiten, canjea,
  entraPorPrimeraVez, anaLoSacaYCarga, veElGrupoCompleto, lecturasDelGrupo, sigueAfuera,
} from '@/src/test-utils/reingreso';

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
jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/src/test-utils/buzonDeContacto').buzonDeContacto());

beforeEach(empezarReingreso);
afterEach(() => jest.restoreAllMocks());

const MINUTO = 60_000;
const olvidarPendientes = () => {
  const almacen = createSecureStorage('groupkeys');
  almacen.getAllKeys().filter(k => k.startsWith('pending_joins')).forEach(k => almacen.set(k, '[]'));
};

async function anaCargaDespues(): Promise<void> {
  tomar('ana');
  reloj.salto += MINUTO;
  useExpenseStore.getState().addExpense(gasto('despues', ANA.id));
  await publishToGroup(G, ANA.id, 'd-ana');
}

async function bAbreMasTarde(): Promise<void> {
  reloj.salto += 7 * 60 * MINUTO;
  await abrirApp('inv');
}

/** Expulsado B; el link es de `antes` minutos antes (o 1 s después, si es 0). */
async function expulsadoConLink(antes: number): Promise<GroupInvite> {
  await entraPorPrimeraVez();
  let invite = antes > 0 ? anaCreaLink() : undefined;
  reloj.salto += antes * MINUTO;
  await anaLoSacaYCarga();
  await abrirApp('inv');
  reloj.salto += 1000;
  invite ??= anaCreaLink();
  tomar('inv');
  return invite;
}

describe('leído hasta el final y sigo afuera', () => {
  it.each([['dentro del margen', 2], ['posterior y sin admitir', 0]])(
    'link %s: un gasto posterior no baja', async (_, antes) => {
      const invite = await expulsadoConLink(antes);
      await publishClaim(invite, 'd-inv');
      await anaCargaDespues();
      const lecturas = await (tomar('inv'), lecturasDelGrupo());
      await bAbreMasTarde();
      expect(tiene('despues')).toBe(false);
      expect(await lecturasDelGrupo()).toBe(lecturas);
      sigueAfuera();
    });
});

describe('la lectura no llega al final', () => {
  it('se reintenta: el trabado de la 1.0.9 se cura al volver la red', async () => {
    await entraPorPrimeraVez();
    await anaLoSacaYCarga();
    await abrirApp('inv');
    reloj.salto += 1000;
    const invite = anaCreaLink();
    await pideYLoAdmiten(invite);
    // Sin canjear: nada de A le va a volver a avisar.
    buzon.sobres.delete(await deriveInviteTopic(invite.token));
    const topic = await topicDelGrupo();
    // A medias: llega el primer sobre y queda más por leer.
    cortes.corte = { topic, seq: buzon.sobres.get(topic)![0].seq };
    await publishClaim(invite, 'd-inv');
    await abrirApp('inv');
    sigueAfuera();
    cortes.corte = undefined;
    await bAbreMasTarde();
    veElGrupoCompleto();
  });
});

/** La 1.0.9 admite sin mirar la baja y entrega aunque publicar haya fallado. */
async function admiteLa109(invite: GroupInvite, publica: boolean): Promise<void> {
  tomar('ana');
  useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo(), INVITADO.id, syncedNow()).miembros });
  if (publica) await publishToGroup(G, ANA.id, 'd-ana');
  const espia = jest.spyOn(agenda, 'publishNow').mockResolvedValue({ ok: true } as never);
  await processInvite(invite, 'd-ana');
  espia.mockRestore();
}

async function publicaAlFin(): Promise<void> {
  tomar('ana');
  await publishToGroup(G, ANA.id, 'd-ana');
  await bAbreMasTarde();
}

describe('A da el alta después de que B ya leyó y quedó afuera', () => {
  it('A nueva: la entrega vuelve a disparar la lectura', async () => {
    const invite = await expulsadoConLink(0);
    await publishClaim(invite, 'd-inv');
    await abrirApp('inv');
    tomar('ana');
    await processInvite(invite, 'd-ana');
    tomar('inv');
    await canjea(invite);
    await abrirApp('inv');
    veElGrupoCompleto();
  });

  it.each([['publicando', true], ['con la publicación fallida', false]])(
    'A 1.0.9 %s: B entra igual', async (_, publica) => {
      const invite = await expulsadoConLink(0);
      await publishClaim(invite, 'd-inv');
      await abrirApp('inv');
      await admiteLa109(invite, publica);
      tomar('inv');
      expect(await canjea(invite)).toEqual([G]);
      await abrirApp('inv');
      // La publicación que falló sale más tarde.
      tomar('ana');
      await publishToGroup(G, ANA.id, 'd-ana');
      await bAbreMasTarde();
      veElGrupoCompleto();
    });
});

describe('la anotación que nace de una entrega o de un reenvío no se rebaja', () => {
  async function entregaSinEstado(): Promise<GroupInvite> {
    const invite = await expulsadoConLink(0);
    await publishClaim(invite, 'd-inv');
    await admiteLa109(invite, false);
    tomar('inv');
    await canjea(invite);
    return invite;
  }

  it('tocar de nuevo el link antes de que A publique no la suelta', async () => {
    const invite = await entregaSinEstado();
    // Sin la entrega en el buzón, sólo la anotación puede traer el grupo.
    buzon.sobres.delete(await deriveInviteTopic(invite.token));
    await publishClaim(invite, 'd-inv');
    await publicaAlFin();
    veElGrupoCompleto();
  });

  it('un reenvío de la clave sobre la anotada por mi cuenta la sostiene', async () => {
    const invite = await expulsadoConLink(0);
    buzon.red = false;
    await publishClaim(invite, 'd-inv');
    buzon.red = true;
    anotarReenvios([G], { [G]: syncedNow() });
    await abrirApp('inv');
    tomar('ana');
    useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo(), INVITADO.id, syncedNow()).miembros });
    await publicaAlFin();
    veElGrupoCompleto();
  });
});

describe('expulsado otra vez', () => {
  async function noBajaLoPosterior(): Promise<void> {
    await anaCargaDespues();
    await bAbreMasTarde();
    expect(tiene('despues')).toBe(false);
    sigueAfuera();
  }

  it('con una entrega sin canjear de antes, de un link creado 2 min antes de expulsar', async () => {
    await expulsadoConLink(0);
    entrar(INVITADO);
    const uno = anaCreaLink();
    const otro = anaCreaLink();
    tomar('inv');
    await publishClaim(uno, 'd-inv');
    await publishClaim(otro, 'd-inv');
    tomar('ana');
    await processInvite(uno, 'd-ana');
    await processInvite(otro, 'd-ana');
    tomar('inv');
    await canjea(uno);
    olvidarPendientes(); // el otro link queda sin mirar
    await abrirApp('inv');
    reloj.salto += 2 * MINUTO;
    await anaLoSacaYCarga();
    await abrirApp('inv');
    await publishClaim(otro, 'd-inv');
    await canjea(otro);
    // La lectura que confirma la baja.
    await abrirApp('inv');
    await noBajaLoPosterior();
  });

  it('reingresa y la expulsan antes de su siguiente lectura de contactos', async () => {
    const invite = await expulsadoConLink(0);
    await pideYLoAdmiten(invite);
    await canjea(invite);
    reloj.salto += MINUTO;
    tomar('ana');
    expect(expulsar(G, INVITADO.id, syncedNow())).toBe('ok');
    await publishToGroup(G, ANA.id, 'd-ana');
    tomar('inv');
    await drainNow(G);
    // La lectura que confirma la baja.
    await abrirApp('inv');
    await noBajaLoPosterior();
  });
});

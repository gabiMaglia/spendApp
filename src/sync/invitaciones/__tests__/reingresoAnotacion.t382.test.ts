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
import { deriveInviteTopic } from '@/src/sync/invitaciones/groupInvite';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { conAlta } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { ANA, INVITADO, buzon, tomar, grupo } from '@/src/test-utils/dosTelefonosDeContacto';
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

  /** La 1.0.9 admite sin mirar la baja y entrega aunque publicar haya fallado. */
  async function admiteLa109(invite: GroupInvite, publica: boolean): Promise<void> {
    tomar('ana');
    useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo(), INVITADO.id, syncedNow()).miembros });
    if (publica) await publishToGroup(G, ANA.id, 'd-ana');
    const espia = jest.spyOn(agenda, 'publishNow').mockResolvedValue({ ok: true } as never);
    await processInvite(invite, 'd-ana');
    espia.mockRestore();
  }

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

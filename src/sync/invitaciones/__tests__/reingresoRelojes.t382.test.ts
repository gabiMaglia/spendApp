/**
 * T-382: link y baja se comparan entre relojes de dos teléfonos. A con el reloj
 * corrido respecto del servidor, B en hora. Un link de la 1.0.9 va sellado con
 * el reloj crudo de A; el de la versión nueva, corregido.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { conAlta } from '@/src/algorithms/roster';
import { saveInvite } from '@/src/store/identityStore';
import { syncedNow } from '@/src/utils/syncedClock';
import { ANA, INVITADO, tomar, grupo } from '@/src/test-utils/dosTelefonosDeContacto';
import {
  G, reloj, correrReloj, empezarReingreso, abrirApp, anaCreaLink, pideYLoAdmiten, canjea,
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

describe('relojes', () => {
  async function conRelojDeAna(minutos: number): Promise<void> {
    await entraPorPrimeraVez();
    correrReloj('ana', minutos * MINUTO);
  }
  const de109 = (invite: GroupInvite): GroupInvite => {
    const viejo = { ...invite, expiresAt: invite.expiresAt + reloj.sesgoDeAna };
    tomar('ana');
    saveInvite(viejo);
    return viejo;
  };
  async function expulsadoConLinkEnElActo(sello: (i: GroupInvite) => GroupInvite): Promise<GroupInvite> {
    await anaLoSacaYCarga();
    await abrirApp('inv');
    reloj.salto += 1000;
    return sello(anaCreaLink());
  }
  /** La 1.0.9 admite sin mirar la baja: da el alta, la publica y entrega. */
  async function pideYAdmiteLa109(invite: GroupInvite): Promise<void> {
    tomar('inv');
    await publishClaim(invite, 'd-inv');
    tomar('ana');
    useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo(), INVITADO.id, syncedNow()).miembros });
    await publishToGroup(G, ANA.id, 'd-ana');
    await processInvite(invite, 'd-ana');
    tomar('inv');
    await canjea(invite);
    await abrirApp('inv');
  }

  it.each([-5, -2, 0, 2, 5])('A nueva corrida %i min: el link emitido en el acto entra', async minutos => {
    await conRelojDeAna(minutos);
    const nuevo = await expulsadoConLinkEnElActo(i => i);
    await pideYLoAdmiten(nuevo);
    await canjea(nuevo);
    veElGrupoCompleto();
  });

  it.each([-4, -2, 0, 2, 5])('link de 1.0.9 con A corrida %i min: B no lo descarta', async minutos => {
    await conRelojDeAna(minutos);
    await pideYAdmiteLa109(await expulsadoConLinkEnElActo(de109));
    veElGrupoCompleto();
  });

  it.each([-5, -2, 2, 5])('A nueva corrida %i min: un link de 10 min antes de expulsar no relee', async minutos => {
    await conRelojDeAna(minutos);
    const viejo = anaCreaLink();
    reloj.salto += 10 * MINUTO;
    await anaLoSacaYCarga();
    await abrirApp('inv');
    const antes = await lecturasDelGrupo();
    await publishClaim(viejo, 'd-inv');
    expect(await lecturasDelGrupo()).toBe(antes);
    sigueAfuera();
  });

  it('dentro del margen: un link de 2 min antes relee, pero A no lo readmite ni llega a verlo', async () => {
    await conRelojDeAna(0);
    const casi = anaCreaLink();
    reloj.salto += 2 * MINUTO;
    await anaLoSacaYCarga();
    await abrirApp('inv');
    await publishClaim(casi, 'd-inv');
    tomar('ana');
    await processInvite(casi, 'd-ana');
    expect(grupo().memberIds).not.toContain(INVITADO.id);
    tomar('inv');
    await processInvite(casi, 'd-inv');
    await abrirApp('inv');
    sigueAfuera();
  });

  it('residual: link de 1.0.9 con A atrasada 10 min, emitido en el acto, B lo da por viejo', async () => {
    await conRelojDeAna(-10);
    await pideYAdmiteLa109(await expulsadoConLinkEnElActo(de109));
    sigueAfuera();
  });

  it.each([-3 * 24 * 60, 3 * 24 * 60])('A corrida %i min (días): su link no nace vencido', async minutos => {
    await conRelojDeAna(minutos);
    const nuevo = await expulsadoConLinkEnElActo(i => i);
    await pideYLoAdmiten(nuevo);
    await canjea(nuevo);
    veElGrupoCompleto();
  });
});

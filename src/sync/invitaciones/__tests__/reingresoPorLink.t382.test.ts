/**
 * T-382: a quien sacaron (o se fue) y vuelve con un link nuevo le tiene que
 * llegar el grupo. Se prueba hasta que lo VE, no hasta que lo admiten.
 */
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { marcarPublicacionPendiente } from '@/src/sync/motor/publicacionPendiente';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { listPendingJoins } from '@/src/store/identityStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { ANA, INVITADO, buzon, tomar, grupo } from '@/src/test-utils/dosTelefonosDeContacto';
import { G, HORA, reloj, empezarReingreso, topicDelGrupo, gasto, tiene, abrirApp, anaCreaLink, pideYLoAdmiten, canjea, entraPorPrimeraVez, anaLoSacaYCarga, expulsadoConLinkNuevo, veElGrupoCompleto, tokenViejo, cortes } from '@/src/test-utils/reingreso';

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
  reloj.salto += 7 * HORA;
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
  reloj.salto += 7 * HORA;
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
  reloj.salto += 1000;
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
    reloj.salto += 1000;
    buzon.red = conRed;
    await salirDelGrupo(G, INVITADO.id);
    buzon.red = true;
    tomar('ana');
    useExpenseStore.getState().addExpense(gasto('mientras-afuera', ANA.id));
    await publishToGroup(G, ANA.id, 'd-ana');
    reloj.salto += 1000;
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
  reloj.salto += 1000;
  await salirDelGrupo(G, INVITADO.id);
  const topic = await topicDelGrupo();
  const antesDeVolver = buzon.sobres.get(topic)!.at(-1)!.seq;
  tomar('ana');
  useExpenseStore.getState().addExpense(gasto('mientras-afuera', ANA.id));
  reloj.salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  cortes.corte = { topic, seq: antesDeVolver };
  await canjea(nuevo);
  await abrirApp('inv');
  cortes.corte = undefined;
  reloj.salto += 7 * HORA;
  await drainContactsNow(async () => {});
  veElGrupoCompleto();
});

it.each(['el nuevo', 'el primero'])('expulsado otra vez, y con %s link ya usado: no recibe nada', async cual => {
  await entraPorPrimeraVez();
  const primero = tokenViejo!;
  await anaLoSacaYCarga();
  await abrirApp('inv');
  reloj.salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  await canjea(nuevo);
  await abrirApp('inv');
  await anaLoSacaYCarga();
  await abrirApp('inv');
  reloj.salto += 7 * HORA;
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
  reloj.salto += 7 * HORA;
  await abrirApp('inv');
  expect(buzon.pedidos).not.toContain(await topicDelGrupo());
});

it('con otra clave local no se relee el grupo', async () => {
  const nuevo = await expulsadoConLinkNuevo();
  useGroupKeyStore.setState({ keys: [{ ...useGroupKeyStore.getState().getKey(G)!, key: 'cd'.repeat(32) }] });
  // Lo que anotó el pedido, con la clave buena, no es lo que se prueba acá.
  const s = createSecureStorage('groupkeys');
  s.getAllKeys().filter(k => k.startsWith('group_arrivals')).forEach(k => s.delete(k));
  expect(await processInvite(nuevo, 'd-inv')).toEqual([]);
  expect(createSecureStorage('groupkeys').getAllKeys().some(k => k.startsWith('group_arrivals')
    && createSecureStorage('groupkeys').getString(k) !== '{}')).toBe(false);
});

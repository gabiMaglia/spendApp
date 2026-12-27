/**
 * T-365: a quien sacaron y vuelven a sumar por contacto le llega, con aviso e
 * historial. La app no purga al expulsado: conserva su copia y su clave.
 */
import { useExpenseStore } from '@/src/store/expenseStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { reintentarPublicacionesPendientes } from '@/src/sync/motor/agendaDePublicacion';
import { marcarPublicacionPendiente, estaPublicacionPendiente } from '@/src/sync/motor/publicacionPendiente';
import { sendGroupKey } from '@/src/sync/contactos/contactChannel';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { salirDelGrupo, completarSalidasPendientes } from '@/src/services/salirDelGrupo';
import { announce } from '@/src/services/notifications';
import { useGroupStore } from '@/src/store/groupStore';
import { conAlta } from '@/src/algorithms/roster';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { syncedNow } from '@/src/utils/syncedClock';
import {
  ANA, INVITADO, CLAVE, buzon, reiniciarTelefonos, tomar, betoAbreLaApp, losDosAdentro, grupo, teSumaron,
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
      if (buzon.caidos.has(topic)) return { ok: false, reason: 'network' };
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

let salto = 0;
const ahoraReal = Date.now.bind(Date);
beforeEach(() => {
  salto = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + salto);
  reiniciarTelefonos();
});

const gasto = (id: string, quien: string) => ({
  id, groupId: 'grupo-2', description: id, amount: 100, currency: 'ARS',
  paidById: quien, splits: [{ userId: quien, amount: 100 }], splitMode: 'equal', category: 'food',
  date: 1, createdAt: 1, createdById: quien, updatedAt: syncedNow(), isDeleted: false,
}) as never;
const tiene = (id: string) => useExpenseStore.getState().expenses.some(e => e.id === id);

async function anaPublica(): Promise<void> {
  tomar('ana');
  await drainNow('grupo-2');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
}

async function anaManda(): Promise<void> {
  tomar('ana');
  expect(await sendGroupKey(INVITADO.id, grupo(), 'd-ana')).toBe(true);
}

/** Ana lo saca de verdad y el teléfono de Beto se entera al sincronizar. */
async function betoExpulsado(): Promise<void> {
  await losDosAdentro();
  await drainNow('grupo-2');
  expect(expulsar('grupo-2', INVITADO.id, syncedNow() + 1)).toBe('ok');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  tomar('inv');
  await drainNow('grupo-2');
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  jest.mocked(announce).mockClear();
}

async function anaLoVuelveAMeter(): Promise<void> {
  tomar('ana');
  await drainNow('grupo-2');
  useGroupStore.getState().updateGroup('grupo-2', { miembros: conAlta(grupo(), INVITADO.id, syncedNow() + 2).miembros });
}

/** Al terminar la relectura la publicación pendiente sale sola, sin esperarla. */
async function publicado(): Promise<void> {
  for (let i = 0; i < 100 && estaPublicacionPendiente('grupo-2'); i++) await new Promise(r => setTimeout(r, 50));
  expect(estaPublicacionPendiente('grupo-2')).toBe(false);
}

function adentroConAviso(): void {
  expect(grupo().memberIds).toContain(INVITADO.id);
  expect(teSumaron()).toBe(1);
}

it('le llega con aviso y con el historial, sin perder lo que no había publicado', async () => {
  await losDosAdentro();
  tomar('inv');
  useExpenseStore.getState().addExpense(gasto('sin-publicar', INVITADO.id));
  marcarPublicacionPendiente('grupo-2');
  tomar('ana');
  await drainNow('grupo-2');
  expect(expulsar('grupo-2', INVITADO.id, syncedNow() + 1)).toBe('ok');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  tomar('inv');
  await drainNow('grupo-2');
  jest.mocked(announce).mockClear();

  await anaLoVuelveAMeter();
  useExpenseStore.getState().addExpense(gasto('mientras-tanto', ANA.id));
  await anaPublica();
  await anaManda();
  await betoAbreLaApp();

  adentroConAviso();
  expect(tiene('mientras-tanto')).toBe(true);
  expect(tiene('sin-publicar')).toBe(true);
  await publicado();
  await anaPublica();
  expect(tiene('sin-publicar')).toBe(true);
  await betoAbreLaApp();
  expect(teSumaron()).toBe(1);
});

it('si la bajada falla al volver, llega en la lectura siguiente', async () => {
  await betoExpulsado();
  await anaLoVuelveAMeter();
  await anaPublica();
  await anaManda();
  const topic = await deriveTopic(fromHex(CLAVE), 1);
  buzon.caidos.add(topic);
  await betoAbreLaApp();
  buzon.caidos.clear();
  expect(teSumaron()).toBe(0);
  await betoAbreLaApp();
  adentroConAviso();
});

it('si la clave llega antes que la publicación del alta, lo reintenta', async () => {
  await betoExpulsado();
  await anaLoVuelveAMeter();
  await anaManda();
  await betoAbreLaApp();
  expect(teSumaron()).toBe(0);
  await anaPublica();
  salto = 2 * 60_000;
  await betoAbreLaApp();
  adentroConAviso();
});

it('una salida que espera señal se completa aunque llegue una clave reenviada', async () => {
  await losDosAdentro();
  tomar('inv');
  buzon.red = false;
  await salirDelGrupo('grupo-2', INVITADO.id);
  buzon.red = true;
  await anaManda();
  await betoAbreLaApp();
  salto = 10 * 60_000;
  await reintentarPublicacionesPendientes();
  await completarSalidasPendientes();
  expect(grupo()).toBeUndefined();
  tomar('ana');
  await drainNow('grupo-2');
  expect(grupo().memberIds).not.toContain(INVITADO.id);
});

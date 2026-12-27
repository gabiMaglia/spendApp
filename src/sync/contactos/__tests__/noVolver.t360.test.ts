/**
 * T-360: salir de un grupo (o que te saquen) es definitivo frente a una clave
 * reenviada; un alta nueva sí llega. Dos teléfonos contra un buzón en memoria.
 */
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore } from '@/src/store/personalStore';
import * as avisos from '@/src/services/notifications';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { sendGroupKey } from '@/src/sync/contactos/contactChannel';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { syncedNow } from '@/src/utils/syncedClock';
import { purgeMergedScopes } from '@/src/store/accountLink';
import {
  ANA, INVITADO, GOOGLE, reiniciarTelefonos, tomar, enlazar, quedanDeContactos, asentarMarcas,
  anaLoSumaAUnGrupo, betoAbreLaApp, losDosAdentro, anaReenvia, betoSale, anaLoVuelveASumar,
  noVolvio, tieneElGrupo, grupo, teSumaron,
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

beforeEach(reiniciarTelefonos);

describe.each([['sin enlazar', false], ['enlazando después de salir', true]])('%s', (_caso, enlaza) => {
  async function abre(): Promise<void> {
    tomar('inv');
    if (enlaza) enlazar(GOOGLE);
    (avisos.announce as jest.Mock).mockClear();
    await betoAbreLaApp();
  }

  it.each(['antes', 'después'])('una clave reenviada %s de salir no lo vuelve a meter ni le avisa', async cuando => {
    await losDosAdentro();
    if (cuando === 'antes') await anaReenvia();
    await betoSale();
    if (cuando === 'después') await anaReenvia();
    await abre();
    noVolvio();
    expect(teSumaron()).toBe(0);
  });

  it('si lo vuelven a sumar desde el mismo contacto, le llega', async () => {
    await losDosAdentro();
    await betoSale();
    await anaLoVuelveASumar();
    await abre();
    expect(tieneElGrupo()).toBe(true);
    expect(grupo().memberIds).toContain(INVITADO.id);
    expect(teSumaron()).toBe(1);
  });
});

describe('la cuenta enlazada que sale figurando como invitado', () => {
  async function reenviaYAbre(): Promise<void> {
    await anaReenvia();
    tomar('inv');
    (avisos.announce as jest.Mock).mockClear();
    await betoAbreLaApp();
    noVolvio();
    expect(teSumaron()).toBe(0);
  }

  async function enlazaYSale(): Promise<void> {
    await asentarMarcas();
    await drainNow('grupo-2');
    await betoSale();
  }

  it('de un grupo anterior al enlace', async () => {
    await losDosAdentro();
    tomar('inv');
    enlazar(GOOGLE);
    await enlazaYSale();
    await reenviaYAbre();
  });

  it('de un grupo llegado por el buzón viejo', async () => {
    await quedanDeContactos();
    enlazar(GOOGLE);
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
    await enlazaYSale();
    await reenviaYAbre();
  });

  it('tampoco vuelve con el invitado ya purgado', async () => {
    await losDosAdentro();
    await betoSale();
    enlazar(GOOGLE);
    purgeMergedScopes(Date.now() + 31 * 24 * 60 * 60 * 1000);
    await reenviaYAbre();
  });
});

it('a quien sacaron, una clave reenviada no lo vuelve a meter', async () => {
  await losDosAdentro();
  await drainNow('grupo-2');
  expect(expulsar('grupo-2', INVITADO.id, syncedNow() + 1)).toBe('ok');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  tomar('inv');
  await drainNow('grupo-2');
  tomar('ana');
  expect(await sendGroupKey(INVITADO.id, grupo(), 'd-ana')).toBe(true);
  (avisos.announce as jest.Mock).mockClear();
  await betoAbreLaApp();
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  expect(teSumaron()).toBe(0);
});

it('lo cargado después de que salió no le aparece en Personal', async () => {
  await losDosAdentro();
  await betoSale();
  tomar('ana');
  useExpenseStore.getState().addExpense({
    id: 'tarde', groupId: 'grupo-2', description: 'Hielo', amount: 1000, currency: 'ARS',
    paidById: ANA.id, splits: [{ userId: ANA.id, amount: 500 }, { userId: INVITADO.id, amount: 500 }],
    splitMode: 'equal', category: 'food', date: 1, createdAt: 1, createdById: ANA.id, updatedAt: 1, isDeleted: false,
  } as never);
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  await anaReenvia();
  await betoAbreLaApp();
  noVolvio();
  expect(usePersonalStore.getState().entries).toEqual([]);
  expect(useExpenseStore.getState().expenses.some(e => e.id === 'tarde')).toBe(false);
});

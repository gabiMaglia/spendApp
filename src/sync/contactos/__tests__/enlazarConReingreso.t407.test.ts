/**
 * T-407: enlazar un invitado con una cuenta no pierde la llegada que tenía
 * pendiente. Dos teléfonos contra un buzón en memoria.
 */
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useAuthStore } from '@/src/store/authStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { mergeAccounts } from '@/src/store/accountLink';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { syncedNow } from '@/src/utils/syncedClock';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import * as avisos from '@/src/services/notifications';
import {
  ANA, INVITADO, GOOGLE, CLAVE, buzon, reiniciarTelefonos, tomar, entrar, enlazar, quedanDeContactos,
  anaLoSumaAUnGrupo, betoAbreLaApp, losDosAdentro, anaLoVuelveASumar, grupo, teSumaron, asentarMarcas,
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
    sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0, red: true,
    caidos: new Set<string>(), pedidos: [] as string[],
  };
  return {
    __buzon: buzon,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string) => {
      const seq = ++buzon.seq;
      buzon.sobres.set(topic, [...(buzon.sobres.get(topic) ?? []), { seq, payload }]);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number) => {
      if (buzon.caidos.has(topic)) return { ok: false, reason: 'network' };
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

const ahoraReal = Date.now.bind(Date);
let reloj = 0;
beforeEach(() => {
  reloj = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + reloj);
  reiniciarTelefonos();
});
afterEach(() => jest.restoreAllMocks());

const topicDelGrupo = () => deriveTopic(fromHex(CLAVE), 1);
const limpiarAvisos = () => (avisos.announce as jest.Mock).mockClear();
const adentro = () => !!useGroupStore.getState().getById('grupo-2')?.memberIds.includes(INVITADO.id);

async function anaExpulsa(): Promise<void> {
  reloj += 3600e3; tomar('ana');
  await drainNow('grupo-2');
  expect(expulsar('grupo-2', INVITADO.id, syncedNow())).toBe('ok');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  reloj += 3600e3;
}

async function anaCarga(id: string): Promise<void> {
  reloj += 3600e3; tomar('ana');
  useExpenseStore.getState().addExpense({
    id, groupId: 'grupo-2', description: 'Hielo', amount: 10, currency: 'ARS', paidById: ANA.id,
    splits: [{ userId: ANA.id, amount: 10 }], splitMode: 'equal', category: 'food',
    date: 1, createdAt: 1, createdById: ANA.id, updatedAt: syncedNow(), isDeleted: false,
  } as never);
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
}

/** Expulsado y vuelto a sumar; la primera bajada falla. */
async function reingresoPendiente(): Promise<void> {
  await losDosAdentro();
  await anaExpulsa();
  tomar('inv'); await drainNow('grupo-2');
  expect(adentro()).toBe(false);
  await anaLoVuelveASumar();
  buzon.caidos.add(await topicDelGrupo());
  limpiarAvisos();
  await betoAbreLaApp();
  await asentarMarcas();
  expect(adentro()).toBe(false);
}

async function enlazaYAbre(veces = 1): Promise<void> {
  tomar('inv');
  enlazar(GOOGLE);
  await asentarMarcas();
  buzon.caidos.clear();
  for (let i = 0; i < veces; i++) { reloj += 7 * 3600e3; await betoAbreLaApp(); }
}

it('entra sola en la cuenta enlazada, con un solo aviso', async () => {
  await reingresoPendiente();
  await enlazaYAbre(3);
  expect(adentro()).toBe(true);
  expect(teSumaron()).toBe(1);
});

it('expulsada otra vez antes de leer: no vuelve, ni baja lo posterior, ni queda anotada', async () => {
  await reingresoPendiente();
  await anaExpulsa();
  await enlazaYAbre();
  await anaCarga('posterior');
  tomar('inv'); reloj += 7 * 3600e3; await betoAbreLaApp();
  expect(adentro()).toBe(false);
  expect(teSumaron()).toBe(0);
  expect(useExpenseStore.getState().expenses.some(e => e.id === 'posterior')).toBe(false);
  expect(createSecureStorage('groupkeys').getString(`group_arrivals_v1::u:${GOOGLE.id}`)).toBe('{}');
});

it('llegada nueva pendiente y la cuenta destino ya en el grupo: avisa una vez y no borra nada', async () => {
  await quedanDeContactos();
  await anaLoSumaAUnGrupo();
  buzon.caidos.add(await topicDelGrupo());
  await betoAbreLaApp();
  await asentarMarcas();
  // La cuenta de Google ya tenía el grupo en este teléfono.
  tomar('inv');
  useAuthStore.getState().signOut();
  entrar(GOOGLE);
  useGroupStore.getState().addGroup({
    id: 'grupo-2', name: 'Asado', memberIds: [ANA.id, GOOGLE.id],
    miembros: { [ANA.id]: { estado: 'in', at: 1 }, [GOOGLE.id]: { estado: 'in', at: 1 } },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
  flushScopedWrites();
  useAuthStore.getState().signOut();
  entrar(INVITADO);
  limpiarAvisos();
  await enlazaYAbre(2);
  expect(teSumaron()).toBe(1);
  expect(grupo()).toBeDefined();
});

describe('dos anotaciones del mismo grupo', () => {
  const k = (uid: string) => `group_arrivals_v1::u:${uid}`;
  const storage = () => createSecureStorage('groupkeys');
  const anotar = (uid: string, v: object) => storage().set(k(uid), JSON.stringify(v));
  const leidas = () => JSON.parse(storage().getString(k('destino'))!);
  const base = { proximo: 99, espera: 5, copia: false, avisar: false };

  it('se suman: avisa y relee si alguna lo pedía, vale el alta más nueva y sigue viva si una lo está', () => {
    anotar('origen', { g: { ...base, avisar: true, sello: 5, abandonada: true }, solo: { ...base, sello: 1 } });
    anotar('destino', { g: { ...base, copia: true, sello: 9 }, otro: base });
    mergeAccounts('origen', 'destino');
    const primera = leidas();
    expect(primera.g).toEqual({ copia: true, avisar: true, releer: true, abandonada: false, sello: 9, proximo: 0, espera: 0 });
    expect(primera.solo).toMatchObject({ copia: false, releer: false, sello: 1 });
    expect(primera.otro).toEqual(base);
    // Cortada y repetida: queda igual, y el origen sigue entero.
    mergeAccounts('origen', 'destino');
    expect(leidas()).toEqual(primera);
    expect(storage().getString(k('origen'))).toBeDefined();
  });

  it('si la cuenta destino ya tiene el grupo, cuenta como copia: nada lo borra y se relee', () => {
    anotar('origen', { g: { ...base, avisar: true } });
    createSecureStorage('groups').set('data_v1::u:destino', JSON.stringify([
      { id: 'g', name: 'x', memberIds: [], miembros: {}, currency: 'ARS', createdById: 'y', createdAt: 1, updatedAt: 1, isDeleted: false },
    ]));
    mergeAccounts('origen', 'destino');
    expect(leidas().g).toMatchObject({ copia: true, releer: true, avisar: true });
  });

  it('gana el sello que existe, y abandonada sólo si las dos lo estaban', () => {
    anotar('origen', { g: { ...base, abandonada: true }, h: { ...base, abandonada: true } });
    anotar('destino', { g: { ...base, sello: 4, avisar: true, abandonada: true } });
    mergeAccounts('origen', 'destino');
    expect(leidas().g).toMatchObject({ sello: 4, avisar: true, abandonada: true });
    expect(leidas().h.sello).toBeUndefined();
    expect(leidas().h.abandonada).toBe(true);
  });

  it('un scope corrupto no tumba la fusión', () => {
    storage().set(k('origen'), '{no');
    anotar('destino', { g: base });
    expect(() => mergeAccounts('origen', 'destino')).not.toThrow();
    expect(leidas()).toEqual({ g: base });
  });
});

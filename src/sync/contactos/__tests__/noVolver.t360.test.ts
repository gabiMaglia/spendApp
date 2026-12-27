/**
 * T-360: salir de un grupo (o que te saquen) es definitivo frente a una clave
 * reenviada; un alta nueva sí llega. Dos teléfonos contra un buzón en memoria.
 */
import { Alert } from 'react-native';
import { processAllInvites } from '@/src/sync/invitaciones/inviteEngine';
import { reintentarReclamos } from '@/src/sync/invitaciones/reclamosPendientes';
import { publishContactClaim, processAllContactInvites } from '@/src/sync/contactos/contactInviteEngine';
import { createContactInvite, type ContactInvite } from '@/src/sync/contactos/contactInvite';
import { drainGroup, publishToGroup } from '@/src/sync/motor/relaySync';
import { ofrecerFusionDeInvitado } from '@/src/screens/auth/cuentaDeLogin';
import { rehydrateForActiveUser } from '@/src/store/session';
import { useAuthStore, recordGuestAccount } from '@/src/store/authStore';
import { purgeMergedScopes } from '@/src/store/accountLink';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import {
  ensureIdentity, ensureWrapKeypair, saveContactInvite,
} from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

import { useExpenseStore } from '@/src/store/expenseStore';
import { sendGroupKey, ensureContactSecret } from '@/src/sync/contactos/contactChannel';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import * as avisos from '@/src/services/notifications';
import { salirDelGrupo, purgarGrupoLocalmente } from '@/src/services/salirDelGrupo';
import { usePersonalStore } from '@/src/store/personalStore';
import { conAlta, conBaja } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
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
    escuchados: [] as string[], red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0 };
  return {
    __buzon: buzon,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: (topic: string) => { buzon.escuchados.push(topic); return () => {}; },
    sendEnvelope: async (topic: string, payload: string) => {
      if (!buzon.red) return { ok: false, reason: 'network' };
      const seq = ++buzon.seq;
      buzon.sobres.set(topic, [...(buzon.sobres.get(topic) ?? []), { seq, payload }]);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number) => {
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

const buzon = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzon: { escuchados: string[]; red: boolean; sobres: Map<string, { seq: number; payload: string }[]>; seq: number };
}).__buzon;

// ── Dos teléfonos: se intercambia el contenido de los buckets y se rehidrata ──
type Telefono = Map<string, [string, string][]>;
const telefonos: Record<'ana' | 'inv', Telefono> = { ana: new Map(), inv: new Map() };
let enMano: 'ana' | 'inv' = 'ana';

function tomar(cual: 'ana' | 'inv'): void {
  if (cual === enMano) return;
  flushScopedWrites();
  for (const id of SECURE_IDS) {
    const s = createSecureStorage(id);
    telefonos[enMano].set(id, s.getAllKeys().map(k => [k, s.getString(k)!]));
    s.clearAll();
    for (const [k, v] of telefonos[cual].get(id) ?? []) s.set(k, v);
  }
  enMano = cual;
  useAuthStore.getState().hydrate();
  rehydrateForActiveUser();
}

const usuario = (id: string, name: string, authProvider: User['authProvider'] = 'google'): User => ({
  id, name, email: authProvider === 'guest' ? '' : `${id}@t.com`, authProvider,
  createdAt: 1, updatedAt: 1, isDeleted: false,
});
const ANA = usuario('100000000000000000001', 'Ana');
const INVITADO = usuario('6f1c2a44-9b1e-4c57-8f0a-2d3b5e7a9c11', 'Invitado', 'guest');
const GOOGLE = usuario('100000000000000000002', 'Beto');

function entrar(u: User): void {
  useAuthStore.getState().setUser(u);
  rehydrateForActiveUser();
}

/** Lo que hace la app al loguearse desde el invitado. */
function enlazar(cuenta: User, sumar = true): void {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation((_t, _b, botones) => {
    botones?.[sumar ? 1 : 0]?.onPress?.();
  });
  useAuthStore.getState().signOut();
  entrar(cuenta);
  ofrecerFusionDeInvitado(((k: string) => k) as never, cuenta.id, cuenta.name);
  alerta.mockRestore();
}

/** Una vuelta del motor en el teléfono que está en la mano. */
async function vuelta(): Promise<void> {
  const d = `d-${enMano}`;
  await reintentarReclamos(d);
  const adoptados = await processAllInvites(d);
  await processAllContactInvites(d);
  for (const g of adoptados) await drainGroup(g, useAuthStore.getState().currentUser!.id, d, 0);
}

const CLAVE = 'ab'.repeat(32);

function anaInvitaContacto(): ContactInvite {
  tomar('ana');
  const inv = createContactInvite('Ana', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  saveContactInvite(inv);
  return inv;
}

async function pedir(pedido: () => Promise<boolean>): Promise<void> {
  tomar('inv');
  entrar(INVITADO);
  recordGuestAccount(INVITADO.id);
  await pedido();
}

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  telefonos.ana.clear();
  telefonos.inv.clear();
  buzon.sobres.clear();
  buzon.red = true;
  enMano = 'inv';
  tomar('ana');
  entrar(ANA);
});

/** Beto, como invitado, y Ana quedan de contactos. Devuelve el secreto de invitado. */
async function quedanDeContactos(): Promise<string> {
  const inv = anaInvitaContacto();
  await pedir(() => publishContactClaim(inv, 'd-inv'));
  tomar('ana'); await vuelta(); tomar('inv'); await vuelta();
  return ensureContactSecret()!;
}

/** `adoptKeys` marca el grupo sin esperar. */
const asentarMarcas = () => new Promise(r => setTimeout(r, 50));

/** Ana arma un grupo nuevo con el contacto «invitado» y le manda la clave. */
async function anaLoSumaAUnGrupo(a = INVITADO.id): Promise<void> {
  tomar('ana');
  useGroupStore.getState().addGroup({
    id: 'grupo-2', name: 'Asado', memberIds: [ANA.id, a],
    miembros: { [ANA.id]: { estado: 'in', at: 1 }, [a]: { estado: 'in', at: 1 } },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
  await drainNow('grupo-2');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  expect(await sendGroupKey(a, useGroupStore.getState().getById('grupo-2')!, 'd-ana')).toBe(true);
}

async function betoAbreLaApp(): Promise<void> {
  tomar('inv');
  await drainContactsNow(async () => {});
}

const tieneElGrupo = () => useGroupKeyStore.getState().getKey('grupo-2')?.key === CLAVE;

beforeEach(() => { jest.spyOn(avisos, 'announce').mockResolvedValue(undefined as never); });

const grupo = () => useGroupStore.getState().getById('grupo-2')!;
const teSumaron = () => (avisos.announce as jest.Mock).mock.calls
  .flatMap(c => c[0] as { kind: string }[]).filter(n => n.kind === 'joined').length;

/** Los dos en el grupo y al día. */
async function losDosAdentro(): Promise<void> {
  await quedanDeContactos();
  await anaLoSumaAUnGrupo();
  await betoAbreLaApp();
  await asentarMarcas();
  await drainNow('grupo-2');
  await publishToGroup('grupo-2', INVITADO.id, 'd-inv');
  tomar('ana');
  await drainGroup('grupo-2', ANA.id, 'd-ana', 0);
}

/** Ana vuelve a mandar la clave sin haberse enterado de nada nuevo. */
async function anaReenvia(): Promise<void> {
  tomar('ana');
  expect(await sendGroupKey(INVITADO.id, grupo(), 'd-ana')).toBe(true);
}

async function betoSale(como = INVITADO.id): Promise<void> {
  tomar('inv');
  await salirDelGrupo('grupo-2', como);
  expect(grupo()).toBeUndefined();
}

async function anaLoVuelveASumar(): Promise<void> {
  tomar('ana');
  await drainGroup('grupo-2', ANA.id, 'd-ana', 0);
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  useGroupStore.getState().updateGroup('grupo-2', { miembros: conAlta(grupo(), INVITADO.id, syncedNow() + 1).miembros });
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  await anaReenvia();
}

function noVolvio(): void {
  expect(tieneElGrupo()).toBe(false);
  expect(grupo()).toBeUndefined();
}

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
  await anaReenvia();
  useGroupStore.getState().updateGroup('grupo-2', { miembros: conBaja(grupo(), INVITADO.id, syncedNow() + 1).miembros });
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  tomar('inv');
  purgarGrupoLocalmente('grupo-2');
  (avisos.announce as jest.Mock).mockClear();
  await betoAbreLaApp();
  noVolvio();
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

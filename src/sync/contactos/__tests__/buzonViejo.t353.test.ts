/**
 * T-353: quien enlazó su cuenta sigue escuchando el buzón de contacto de su
 * identidad de invitado, que es el que tienen guardado quienes lo agregaron.
 * Dos teléfonos de punta a punta contra un buzón en memoria.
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
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import {
  ensureIdentity, ensureWrapKeypair, saveContactInvite,
} from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

import { useExpenseStore } from '@/src/store/expenseStore';
import {
  sendGroupKey, ensureContactSecret, deriveContactTopic, announceContact, announceCardResultado, listPeers,
} from '@/src/sync/contactos/contactChannel';
import { useUserStore } from '@/src/store/userStore';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { subscribeContacts } from '@/src/sync/invitaciones/suscripciones';
import { purgeMergedScopes, barrerScope } from '@/src/store/accountLink';
import { buildBackup } from '@/src/services/backup';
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
  publishNow: async () => ({ ok: true }),
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = {
    alLeer: undefined as undefined | (() => void), alEnviar: undefined as undefined | (() => void),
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
      buzon.alEnviar?.();
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number) => {
      buzon.alLeer?.();
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

const buzon = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzon: { alLeer?: () => void; alEnviar?: () => void; escuchados: string[]; red: boolean; sobres: Map<string, { seq: number; payload: string }[]>; seq: number };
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
const OTRO = usuario('100000000000000000003', 'Caro');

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
  buzon.alLeer = undefined;
  buzon.alEnviar = undefined;
  enMano = 'inv';
  tomar('ana');
  entrar(ANA);
});

const DIA = 24 * 60 * 60 * 1000;

/** Beto, como invitado, y Ana quedan de contactos. Devuelve el secreto de invitado. */
async function quedanDeContactos(): Promise<string> {
  const inv = anaInvitaContacto();
  await pedir(() => publishContactClaim(inv, 'd-inv'));
  tomar('ana'); await vuelta(); tomar('inv'); await vuelta();
  return ensureContactSecret()!;
}

/** `adoptKeys` marca el grupo sin esperar. */
const asentarMarcas = () => new Promise(r => setTimeout(r, 50));

/** Cambia de cuenta en el teléfono que está en la mano, una sola vez. */
function cambiarA(u: User): () => void {
  return () => {
    buzon.alLeer = undefined;
    buzon.alEnviar = undefined;
    useAuthStore.getState().signOut();
    entrar(u);
  };
}

const sobresEnElBuzon = () => [...buzon.sobres.values()].flat().length;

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

describe('el grupo al que lo suman con el contacto de invitado', () => {
  it('le llega a la cuenta enlazada y carga con el id que figura en el roster', async () => {
    await quedanDeContactos();
    enlazar(GOOGLE);
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
    expect(useGroupStore.getState().getById('grupo-2')?.name).toBe('Asado');

    useExpenseStore.getState().addExpense({
      id: 'e1', groupId: 'grupo-2', description: 'Carne', amount: 1000, currency: 'ARS',
      paidById: GOOGLE.id, splits: [{ userId: GOOGLE.id, amount: 500 }, { userId: ANA.id, amount: 500 }],
      splitMode: 'equal', category: 'food', date: 1, createdAt: 1, createdById: GOOGLE.id,
      updatedAt: 1, isDeleted: false,
    } as never);
    await asentarMarcas();
    await drainNow('grupo-2');
    await publishToGroup('grupo-2', GOOGLE.id, 'd-inv');
    tomar('ana');
    await drainGroup('grupo-2', ANA.id, 'd-ana', 0);
    const gasto = useExpenseStore.getState().expenses.find(e => e.id === 'e1')!;
    expect(gasto.paidById).toBe(INVITADO.id);
    expect(gasto.splits.map(s => s.userId).sort()).toEqual([ANA.id, INVITADO.id].sort());
  });

  it('escucha los dos buzones', async () => {
    const viejo = await quedanDeContactos();
    enlazar(GOOGLE);
    buzon.escuchados.length = 0;
    await subscribeContacts(() => {});
    expect(buzon.escuchados).toContain(await deriveContactTopic(viejo));
    expect(buzon.escuchados).toContain(await deriveContactTopic(ensureContactSecret()!));
  });

  it('después de purgarse el invitado lo sigue recibiendo', async () => {
    await quedanDeContactos();
    enlazar(GOOGLE);
    await betoAbreLaApp();
    purgeMergedScopes(Date.now() + 31 * DIA);
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
  });

  it('sin enlazar no hereda el buzón', async () => {
    await quedanDeContactos();
    enlazar(OTRO, false);
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(false);
  });

  it('en su buzón viejo una entrega para otro id no sirve', async () => {
    await quedanDeContactos();
    enlazar(GOOGLE);
    // Ana tiene, para OTRO, el buzón viejo de Beto: la entrega va dirigida a OTRO.
    tomar('ana');
    const peers = createSecureStorage('users');
    const k = `contact_peers_v1::u:${ANA.id}`;
    const todos = JSON.parse(peers.getString(k)!);
    peers.set(k, JSON.stringify({ ...todos, [OTRO.id]: todos[INVITADO.id] }));
    await anaLoSumaAUnGrupo(OTRO.id);
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(false);
  });

  it('no vuelve a entrar a un grupo que dejó antes de enlazar', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
    useGroupKeyStore.getState().forgetKey('grupo-2');
    enlazar(GOOGLE);
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(false);
  });
});

describe('cambio de cuenta mientras se lee', () => {
  it('la otra cuenta no lee el buzón de invitado ni manda su tarjeta', async () => {
    const viejo = await quedanDeContactos();
    enlazar(GOOGLE);
    tomar('ana');
    expect(await announceContact(viejo, 'd-ana')).toBe(true);
    tomar('inv');
    const antes = sobresEnElBuzon();
    buzon.alLeer = cambiarA(OTRO);
    await drainContactsNow(async () => {});
    expect(useAuthStore.getState().currentUser?.id).toBe(OTRO.id);
    expect(listPeers()).toEqual({});
    expect(useUserStore.getState().getUserById(ANA.id)).toBeUndefined();
    expect(sobresEnElBuzon()).toBe(antes);
  });

  it('si cambia mientras se contesta una tarjeta, no sale ninguna más', async () => {
    const viejo = await quedanDeContactos();
    enlazar(GOOGLE);
    for (const [userId, name] of [['dina', 'Dina'], ['eva', 'Eva']]) {
      await announceCardResultado({
        kind: 'contact', userId: userId!, name: name!, contactSecret: 'cd'.repeat(32),
        wrapPublicKey: 'ef'.repeat(32), identityPublicKey: 'aa'.repeat(32), sentAt: 1,
      }, viejo, 'd-x');
    }
    const antes = sobresEnElBuzon();
    buzon.alEnviar = cambiarA(OTRO);
    await drainContactsNow(async () => {});
    expect(sobresEnElBuzon()).toBe(antes + 1);
  });
});

describe('un grupo que dejó siendo invitado', () => {
  it('no vuelve al enlazar, aunque le hayan reenviado la clave sin que la leyera', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
    // Ana todavía no sabe que se fue y le reenvía la clave.
    tomar('ana');
    await sendGroupKey(INVITADO.id, useGroupStore.getState().getById('grupo-2')!, 'd-ana');
    tomar('inv');
    await salirDelGrupo('grupo-2', INVITADO.id);
    expect(tieneElGrupo()).toBe(false);
    enlazar(GOOGLE);
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(false);
  });
});

describe('enlazado hace más de 30 días sin abrir la app', () => {
  it('el secreto se copia antes de purgar al invitado', async () => {
    await quedanDeContactos();
    enlazar(GOOGLE);
    const despues = Date.now() + 31 * DIA;
    const reloj = jest.spyOn(Date, 'now').mockReturnValue(despues);
    rehydrateForActiveUser();
    reloj.mockRestore();
    await anaLoSumaAUnGrupo();
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
  });
});

describe('el secreto viejo', () => {
  it('no sale en el respaldo y se va al borrar la cuenta', async () => {
    const viejo = await quedanDeContactos();
    enlazar(GOOGLE);
    await betoAbreLaApp();
    flushScopedWrites();
    const s = createSecureStorage('users');
    const conElViejo = () => s.getAllKeys()
      .filter(k => k.endsWith(`::u:${GOOGLE.id}`) && s.getString(k)!.includes(viejo));
    expect(conElViejo()).toHaveLength(1);
    expect(JSON.stringify(buildBackup())).not.toContain(viejo);
    barrerScope(GOOGLE.id);
    expect(conElViejo()).toHaveLength(0);
  });
});

/**
 * T-329: un invitado pide entrar (grupo o contacto) y, antes de que le llegue
 * la entrega, enlaza Google/Apple. Dos teléfonos de punta a punta contra un
 * buzón en memoria.
 */
import { Alert } from 'react-native';
import { publishClaim, processAllInvites } from '../inviteEngine';
import { reintentarReclamos } from '../reclamosPendientes';
import { createInvite, openGrant, type GroupInvite } from '../groupInvite';
import { publishContactClaim, processAllContactInvites } from '@/src/sync/contactos/contactInviteEngine';
import { createContactInvite, openContactGrant, type ContactInvite } from '@/src/sync/contactos/contactInvite';
import { listPeers } from '@/src/sync/contactos/contactPeers';
import { drainGroup } from '@/src/sync/motor/relaySync';
import { ofrecerFusionDeInvitado } from '@/src/screens/auth/cuentaDeLogin';
import { rehydrateForActiveUser } from '@/src/store/session';
import { useAuthStore, recordGuestAccount } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { rosterCanonico, esYo } from '@/src/store/identityAlias';
import {
  ensureIdentity, ensureWrapKeypair, saveInvite, saveContactInvite,
  listPendingJoins, listPendingContactClaims,
} from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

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
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = { red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0 };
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
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

const buzon = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzon: { red: boolean; sobres: Map<string, { seq: number; payload: string }[]>; seq: number };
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

function anaInvitaAlGrupo(): GroupInvite {
  tomar('ana');
  useGroupStore.setState({ groups: [] });
  useGroupStore.getState().addGroup({
    id: 'grupo-1', name: 'Viaje', memberIds: [ANA.id], miembros: { [ANA.id]: { estado: 'in', at: 1 } }, currency: 'ARS', createdById: ANA.id,
    createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-1', key: CLAVE, epoch: 1 }]);
  const inv = createInvite('grupo-1', 'Viaje', ensureIdentity().publicKey);
  saveInvite(inv);
  return inv;
}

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

const miembrosDeAna = () => {
  tomar('ana');
  return useGroupStore.getState().getById('grupo-1')!.memberIds;
};

function esperarQueEntreUnaSolaVez(): void {
  expect(useGroupKeyStore.getState().getKey('grupo-1')?.key).toBe(CLAVE);
  const g = useGroupStore.getState().getById('grupo-1')!;
  expect(g).toBeDefined();
  expect(g.memberIds.some(esYo)).toBe(true);
  expect(rosterCanonico(g.memberIds).filter(id => id === GOOGLE.id)).toHaveLength(1);
  expect(listPendingJoins()).toHaveLength(0);
  // Con el id que pidió entrar; su cuenta nueva es un alias sólo en su teléfono.
  expect(miembrosDeAna()).toHaveLength(2);
  expect(miembrosDeAna().filter(id => id !== ANA.id && id !== INVITADO.id && id !== GOOGLE.id)).toEqual([]);
}

type Orden = 'antes de que el otro procese' | 'después de la entrega' | 'con el pedido sin enviar';
const ORDENES: Orden[] = ['antes de que el otro procese', 'después de la entrega', 'con el pedido sin enviar'];

/** Deja el pedido hecho como invitado, enlaza en el momento pedido y da las vueltas que faltan. */
async function correr(orden: Orden, pedido: () => Promise<boolean>): Promise<void> {
  buzon.red = orden !== 'con el pedido sin enviar';
  await pedir(pedido);
  buzon.red = true;
  if (orden === 'después de la entrega') { tomar('ana'); await vuelta(); tomar('inv'); }
  enlazar(GOOGLE);
  await vuelta();
  tomar('ana'); await vuelta();
  tomar('inv'); await vuelta();
}

describe('control: sin enlazar', () => {
  it('el invitado entra al grupo', async () => {
    const inv = anaInvitaAlGrupo();
    await pedir(() => publishClaim(inv, 'd-inv'));
    tomar('ana'); await vuelta(); tomar('inv'); await vuelta();
    expect(useGroupKeyStore.getState().getKey('grupo-1')?.key).toBe(CLAVE);
    expect(useGroupStore.getState().getById('grupo-1')?.memberIds).toEqual([ANA.id, INVITADO.id]);
  });
});

describe('grupo: enlaza antes de recibir la clave (T-329)', () => {
  it.each(ORDENES)('%s: entra con la cuenta nueva y figura una sola vez', async orden => {
    const inv = anaInvitaAlGrupo();
    await correr(orden, () => publishClaim(inv, 'd-inv'));
    esperarQueEntreUnaSolaVez();
  });

  it('el envío pareció fallar pero sí llegó: entra igual', async () => {
    const inv = anaInvitaAlGrupo();
    await pedir(() => publishClaim(inv, 'd-inv'));
    // Se olvida el acuse: para este teléfono el pedido sigue sin salir.
    const s = createSecureStorage('groupkeys');
    s.set(`pending_joins_v1::u:${INVITADO.id}`, JSON.stringify([{ ...inv, claimUnsent: true }]));
    enlazar(GOOGLE);
    await vuelta();
    tomar('ana'); await vuelta();
    tomar('inv'); await vuelta();
    esperarQueEntreUnaSolaVez();
  });

  it('la cuenta de destino ya había usado este teléfono', async () => {
    const inv = anaInvitaAlGrupo();
    tomar('inv');
    entrar(GOOGLE);
    useAuthStore.getState().signOut();
    await correr('antes de que el otro procese', () => publishClaim(inv, 'd-inv'));
    esperarQueEntreUnaSolaVez();
  });

  // Límite conocido: con la cuenta ya adentro desde otro teléfono, quien invita
  // suma al invitado aparte; desde acá no se puede deshacer.
  it('la cuenta de destino ya era miembro desde otro teléfono: entra y se ve una sola vez', async () => {
    const inv = anaInvitaAlGrupo();
    useGroupStore.getState().updateGroup('grupo-1', {
      miembros: { ...useGroupStore.getState().getById('grupo-1')!.miembros, [GOOGLE.id]: { estado: 'in', at: 2 } },
    });
    await correr('antes de que el otro procese', () => publishClaim(inv, 'd-inv'));
    expect(useGroupKeyStore.getState().getKey('grupo-1')?.key).toBe(CLAVE);
    const g = useGroupStore.getState().getById('grupo-1')!;
    expect(rosterCanonico(g.memberIds).filter(id => id === GOOGLE.id)).toHaveLength(1);
    expect(miembrosDeAna()).toHaveLength(3);
  });

  it('un cambio de cuenta sin enlazar no hereda el pedido', async () => {
    const inv = anaInvitaAlGrupo();
    await pedir(() => publishClaim(inv, 'd-inv'));
    tomar('ana'); await vuelta(); tomar('inv');
    enlazar(OTRO, false);
    await vuelta();
    expect(useGroupKeyStore.getState().getKey('grupo-1')).toBeUndefined();
    expect(listPendingJoins()).toHaveLength(0);
  });

  it('una entrega dirigida a otro no sirve, aunque la cuenta tenga alias', async () => {
    const inv = anaInvitaAlGrupo();
    // Un tercero con el link reclama primero y recibe la entrega.
    tomar('inv');
    entrar(OTRO);
    await publishClaim(inv, 'd-inv');
    useAuthStore.getState().signOut();
    await pedir(() => publishClaim(inv, 'd-inv'));
    tomar('ana'); await vuelta(); tomar('inv');
    // La entrega es para OTRO y en este aparato se puede desenvolver.
    const sobres = [...buzon.sobres.values()].flat();
    const entregas = (await Promise.all(sobres.map(s => openGrant(inv.token, s.payload, inv.inviterFingerprint))))
      .filter(Boolean);
    expect(entregas.map(g => g!.forUserId)).toEqual([OTRO.id]);
    enlazar(GOOGLE);
    await vuelta();
    expect(useGroupKeyStore.getState().getKey('grupo-1')).toBeUndefined();
  });
});

describe('contacto: enlaza antes de recibir la tarjeta (T-329)', () => {
  const anaEnMisContactos = () =>
    Object.values(listPeers()).filter(p => p.identityPublicKey !== undefined);

  it.each(ORDENES)('%s: queda el contacto en la cuenta nueva', async orden => {
    const inv = anaInvitaContacto();
    await correr(orden, () => publishContactClaim(inv, 'd-inv'));
    expect(Object.keys(listPeers())).toEqual([ANA.id]);
    expect(anaEnMisContactos()).toHaveLength(1);
    expect(listPendingContactClaims()).toHaveLength(0);
  });

  it('un cambio de cuenta sin enlazar no hereda el pedido', async () => {
    const inv = anaInvitaContacto();
    await pedir(() => publishContactClaim(inv, 'd-inv'));
    tomar('ana'); await vuelta(); tomar('inv');
    enlazar(OTRO, false);
    await vuelta();
    expect(listPeers()[ANA.id]).toBeUndefined();
  });

  it('una tarjeta dirigida a otro no sirve, aunque la cuenta tenga alias', async () => {
    const inv = anaInvitaContacto();
    tomar('inv');
    entrar(OTRO);
    await publishContactClaim(inv, 'd-inv');
    useAuthStore.getState().signOut();
    await pedir(() => publishContactClaim(inv, 'd-inv'));
    tomar('ana'); await vuelta(); tomar('inv');
    const sobres = [...buzon.sobres.values()].flat();
    const entregas = (await Promise.all(sobres.map(s => openContactGrant(inv.token, s.payload, inv.inviterFingerprint))))
      .filter(Boolean);
    expect(entregas.map(g => g!.forUserId)).toEqual([OTRO.id]);
    enlazar(GOOGLE);
    await vuelta();
    expect(listPeers()[ANA.id]).toBeUndefined();
  });
});

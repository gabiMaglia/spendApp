/**
 * T-338: quien entró como invitado y después enlazó su cuenta sigue figurando
 * con el id de invitado. Su teléfono tiene que ponerle su nombre a ese perfil.
 * Dos teléfonos de punta a punta contra un buzón en memoria.
 */
import { Alert } from 'react-native';
import { publishClaim, processAllInvites } from '@/src/sync/invitaciones/inviteEngine';
import { reintentarReclamos } from '@/src/sync/invitaciones/reclamosPendientes';
import { createInvite, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { processAllContactInvites } from '@/src/sync/contactos/contactInviteEngine';
import { drainGroup, publishToGroup } from '@/src/sync/motor/relaySync';
import { ofrecerFusionDeInvitado } from '@/src/screens/auth/cuentaDeLogin';
import { rehydrateForActiveUser } from '@/src/store/session';
import { useAuthStore, recordGuestAccount } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import {
  ensureIdentity, saveInvite,
} from '@/src/store/identityStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

import { useUserStore } from '@/src/store/userStore';
import { actualizarMiPerfil } from '@/src/store/miPerfil';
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

const yo = () => useAuthStore.getState().currentUser!.id;

/** El de la cuenta publica el grupo y Ana lo baja. */
async function sincronizar(): Promise<void> {
  tomar('inv');
  await publishToGroup('grupo-1', yo(), 'd-inv');
  tomar('ana');
  await drainGroup('grupo-1', ANA.id, 'd-ana', 0);
}

const comoLoVeAna = (id: string) => {
  tomar('ana');
  return useUserStore.getState().getUserName(id);
};

/** Entra como invitado, recibe la clave y publica. */
async function invitadoAdentro(): Promise<void> {
  const inv = anaInvitaAlGrupo();
  await pedir(() => publishClaim(inv, 'd-inv'));
  tomar('ana'); await vuelta(); tomar('inv'); await vuelta();
  await sincronizar();
  expect(comoLoVeAna(INVITADO.id)).toBe('Invitado');
  tomar('inv');
}

describe('quien enlaza estando en el grupo', () => {
  it('los demás pasan a ver el nombre de su cuenta', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    await sincronizar();
    expect(comoLoVeAna(INVITADO.id)).toBe('Beto');
    expect(comoLoVeAna(ANA.id)).toBe('Ana');
  });

  it('si después se cambia el nombre, también les llega', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    await sincronizar();
    tomar('inv');
    actualizarMiPerfil({ name: 'Roberto' });
    await sincronizar();
    expect(comoLoVeAna(INVITADO.id)).toBe('Roberto');
  });

  it('quien ya había enlazado con la versión anterior se arregla al abrir la app', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    // Como quedaba antes: el perfil viejo con el nombre de invitado.
    const viejo = useUserStore.getState().getUserById(INVITADO.id)!;
    useUserStore.getState().addOrUpdateUser({ ...viejo, name: 'Invitado' });
    rehydrateForActiveUser();
    await sincronizar();
    expect(comoLoVeAna(INVITADO.id)).toBe('Beto');
  });

  it('abrir la app de nuevo no vuelve a sellar el perfil', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    const antes = useUserStore.getState().getUserById(INVITADO.id)!.updatedAt;
    rehydrateForActiveUser();
    expect(useUserStore.getState().getUserById(INVITADO.id)!.updatedAt).toBe(antes);
  });

  it('entrar a otra cuenta sin sumar no le cambia el nombre al invitado', async () => {
    await invitadoAdentro();
    enlazar(OTRO, false);
    actualizarMiPerfil({ name: 'Carolina' });
    expect(useUserStore.getState().getUserById(INVITADO.id)).toBeUndefined();
  });

  it('el nombre de relleno no pisa al que ya se ve', async () => {
    await invitadoAdentro();
    enlazar(GOOGLE);
    actualizarMiPerfil({ name: 'Usuario' });
    expect(useUserStore.getState().getUserById(INVITADO.id)!.name).toBe('Beto');
  });
});

// Enlaza antes de que el otro lo admita: el perfil que crea quien invita es
// más nuevo que el enlace, y hay que volver a ganarle.
describe('quien enlaza antes de que lo admitan (T-329)', () => {
  it.each(ORDENES)('%s: el otro ve el nombre de la cuenta', async orden => {
    const inv = anaInvitaAlGrupo();
    await correr(orden, () => publishClaim(inv, 'd-inv'));
    await sincronizar();
    for (const id of miembrosDeAna().filter(m => m !== ANA.id)) expect(comoLoVeAna(id)).toBe('Beto');
  });
});

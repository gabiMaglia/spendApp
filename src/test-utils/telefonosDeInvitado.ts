/**
 * Apoyo de los tests de T-338: dos teléfonos de punta a punta contra un buzón
 * en memoria. Importarlo ANTES que el código de la app: registra los mocks.
 */
import { Alert } from 'react-native';
import { publishClaim, processAllInvites } from '@/src/sync/invitaciones/inviteEngine';
import { reintentarReclamos } from '@/src/sync/invitaciones/reclamosPendientes';
import { createInvite, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { processAllContactInvites } from '@/src/sync/contactos/contactInviteEngine';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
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
  schedulePublish: (g: string) => { mockAgenda.add(g); },
}));
/** Lo que la app tiene programado publicar (el motor real lo agrupa por grupo). */
export const mockAgenda = new Set<string>();
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = { red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0, cortarTras: null as number | null };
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
      if (buzon.cortarTras !== null) {
        if (buzon.cortarTras-- <= 0) return { ok: false, reason: 'network' };
        return { ok: true, envelopes: envelopes.slice(0, 1), cursor: envelopes[0]?.seq ?? desde, more: true };
      }
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

const buzon = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzon: { red: boolean; sobres: Map<string, { seq: number; payload: string }[]>; seq: number; cortarTras: number | null };
}).__buzon;

/** La próxima lectura trae un sobre por tanda y se corta la red tras `tandas`; `null`, normal. */
export function cortarLecturaTras(tandas: number | null): void { buzon.cortarTras = tandas; }

// ── Dos teléfonos: se intercambia el contenido de los buckets y se rehidrata ──
type Telefono = Map<string, [string, string][]>;
export type Aparato = 'ana' | 'inv' | 'inv2';
const telefonos: Record<Aparato, Telefono> = { ana: new Map(), inv: new Map(), inv2: new Map() };
let enMano: Aparato = 'ana';

/** El segundo aparato de la misma cuenta: una copia del primero tal como está. */
export function clonarAparato(): void {
  tomar('inv');
  flushScopedWrites();
  for (const id of SECURE_IDS) {
    const s = createSecureStorage(id);
    telefonos.inv2.set(id, s.getAllKeys().map(k => [k, s.getString(k)!]));
  }
}

export function tomar(cual: Aparato): void {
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
  // Cada teléfono con su id: es el que excluye el drenaje al leer lo ajeno.
  createSecureStorage('groupkeys').set('device_id', `d-${cual}`);
}

export const usuario = (id: string, name: string, authProvider: User['authProvider'] = 'google'): User => ({
  id, name, email: authProvider === 'guest' ? '' : `${id}@t.com`, authProvider,
  createdAt: 1, updatedAt: 1, isDeleted: false,
});
export const ANA = usuario('100000000000000000001', 'Ana');
export const INVITADO = usuario('6f1c2a44-9b1e-4c57-8f0a-2d3b5e7a9c11', 'Invitado', 'guest');
export const GOOGLE = usuario('100000000000000000002', 'Beto');
export const OTRO = usuario('100000000000000000003', 'Caro');

export function entrar(u: User): void {
  useAuthStore.getState().setUser(u);
  rehydrateForActiveUser();
}

/** Lo que hace la app al loguearse desde el invitado. */
export function enlazar(cuenta: User, sumar = true): void {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation((_t, _b, botones) => {
    botones?.[sumar ? 1 : 0]?.onPress?.();
  });
  useAuthStore.getState().signOut();
  entrar(cuenta);
  ofrecerFusionDeInvitado(((k: string) => k) as never, cuenta.id, cuenta.name);
  alerta.mockRestore();
}

/** Una vuelta del motor en el teléfono que está en la mano. */
export async function vuelta(): Promise<void> {
  const d = `d-${enMano}`;
  await reintentarReclamos(d);
  const adoptados = await processAllInvites(d);
  await processAllContactInvites(d);
  for (const g of adoptados) await drainNow(g);
}

const CLAVE = 'ab'.repeat(32);

export function anaInvitaAlGrupo(): GroupInvite {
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

export async function pedir(pedido: () => Promise<boolean>): Promise<void> {
  tomar('inv');
  entrar(INVITADO);
  recordGuestAccount(INVITADO.id);
  await pedido();
}

export function reiniciarTelefonos(): void {
  // Lo que el test anterior dejó sin escribir no puede caer sobre los buckets limpios.
  flushScopedWrites();
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  telefonos.ana.clear();
  telefonos.inv.clear();
  telefonos.inv2.clear();
  mockAgenda.clear();
  buzon.sobres.clear();
  buzon.red = true;
  buzon.cortarTras = null;
  enMano = 'inv';
  tomar('ana');
  entrar(ANA);
}

export const miembrosDeAna = () => {
  tomar('ana');
  return useGroupStore.getState().getById('grupo-1')!.memberIds;
};

export type Orden = 'antes de que el otro procese' | 'después de la entrega' | 'con el pedido sin enviar';
export const ORDENES: Orden[] = ['antes de que el otro procese', 'después de la entrega', 'con el pedido sin enviar'];

/** Deja el pedido hecho como invitado, enlaza en el momento pedido y da las vueltas que faltan. */
export async function correr(orden: Orden, pedido: () => Promise<boolean>): Promise<void> {
  buzon.red = orden !== 'con el pedido sin enviar';
  await pedir(pedido);
  buzon.red = true;
  if (orden === 'después de la entrega') { tomar('ana'); await vuelta(); tomar('inv'); }
  enlazar(GOOGLE);
  await vuelta();
  tomar('ana'); await vuelta();
  tomar('inv'); await vuelta();
}

/** Como el motor: primero lee el buzón y recién ahí publica (T-347). */
export async function publicar(grupo: string): Promise<void> {
  const uid = useAuthStore.getState().currentUser!.id;
  await drainNow(grupo);
  // Una marca puesta con la lectura en vuelo la descarta; el motor vuelve a leer.
  if (estaPendienteDeDrenaje(grupo)) await drainNow(grupo);
  expect((await publishToGroup(grupo, uid, `d-${enMano}`)).ok).toBe(true);
}

/** El de la cuenta publica el grupo y Ana lo baja. */
export async function sincronizar(): Promise<void> {
  tomar('inv');
  await publicar('grupo-1');
  tomar('ana');
  await drainNow('grupo-1');
}

export const comoLoVeAna = (id: string) => {
  tomar('ana');
  return useUserStore.getState().getUserName(id);
};

/** Entra como invitado, recibe la clave y publica. */
export async function invitadoAdentro(): Promise<void> {
  const inv = anaInvitaAlGrupo();
  await pedir(() => publishClaim(inv, 'd-inv'));
  tomar('ana'); await vuelta(); tomar('inv'); await vuelta();
  await sincronizar();
  expect(comoLoVeAna(INVITADO.id)).toBe('Invitado');
  tomar('inv');
}

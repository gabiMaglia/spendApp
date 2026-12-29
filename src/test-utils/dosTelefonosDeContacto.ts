/**
 * Dos teléfonos que se hablan por contacto contra un buzón en memoria (T-360).
 * Cada test declara sus `jest.mock`; acá están los pasos.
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
import { sendGroupKey, ensureContactSecret } from '@/src/sync/contactos/contactChannel';
import { confiarEnContacto } from '@/src/sync/contactos/contactPeers';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import * as avisos from '@/src/services/notifications';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { conAlta } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';

export const buzon = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzon: {
    red: boolean; sobres: Map<string, { seq: number; payload: string }[]>;
    caidos: Set<string>; pedidos: string[];
    /** Lo que pasa en el teléfono mientras espera la respuesta de ese topic, una vez. */
    enVuelo?: { topic: string; hacer: () => void };
  };
}).__buzon;

// ── Dos teléfonos: se intercambia el contenido de los buckets y se rehidrata ──
type Telefono = Map<string, [string, string][]>;
const telefonos: Record<'ana' | 'inv', Telefono> = { ana: new Map(), inv: new Map() };
let enMano: 'ana' | 'inv' = 'ana';

export function tomar(cual: 'ana' | 'inv'): void {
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
export const ANA = usuario('100000000000000000001', 'Ana');
export const INVITADO = usuario('6f1c2a44-9b1e-4c57-8f0a-2d3b5e7a9c11', 'Invitado', 'guest');
export const GOOGLE = usuario('100000000000000000002', 'Beto');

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
  for (const g of adoptados) await drainGroup(g, useAuthStore.getState().currentUser!.id, d, 0);
}

export const CLAVE = 'ab'.repeat(32);

export function anaInvitaContacto(): ContactInvite {
  tomar('ana');
  const inv = createContactInvite('Ana', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  saveContactInvite(inv);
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
  buzon.sobres.clear();
  buzon.red = true;
  buzon.caidos.clear();
  buzon.pedidos.length = 0;
  buzon.enVuelo = undefined;
  enMano = 'inv';
  tomar('ana');
  entrar(ANA);
  jest.spyOn(avisos, 'announce').mockResolvedValue(undefined as never).mockClear();
}

/** Beto, como invitado, y Ana quedan de contactos. Devuelve el secreto de invitado. */
export async function quedanDeContactos(): Promise<string> {
  const inv = anaInvitaContacto();
  await pedir(() => publishContactClaim(inv, 'd-inv'));
  tomar('ana'); await vuelta();
  // T-207: es un invitado, no hay registro contra el cual comprobarlo. Ana lo confirma.
  confiarEnContacto(INVITADO.id);
  tomar('inv'); await vuelta();
  return ensureContactSecret()!;
}

/** `adoptKeys` marca el grupo sin esperar. */
export const asentarMarcas = () => new Promise(r => setTimeout(r, 50));

/** Ana arma un grupo nuevo con el contacto «invitado» y le manda la clave. */
export async function anaLoSumaAUnGrupo(a = INVITADO.id): Promise<void> {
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

export async function betoAbreLaApp(): Promise<void> {
  tomar('inv');
  await drainContactsNow(async () => {});
}

export const tieneElGrupo = () => useGroupKeyStore.getState().getKey('grupo-2')?.key === CLAVE;

export const grupo = () => useGroupStore.getState().getById('grupo-2')!;
export const teSumaron = () => (avisos.announce as jest.Mock).mock.calls
  .flatMap(c => c[0] as { kind: string }[]).filter(n => n.kind === 'joined').length;

/** Los dos en el grupo y al día. */
export async function losDosAdentro(): Promise<void> {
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
export async function anaReenvia(): Promise<void> {
  tomar('ana');
  expect(await sendGroupKey(INVITADO.id, grupo(), 'd-ana')).toBe(true);
}

export async function betoSale(como = INVITADO.id): Promise<void> {
  tomar('inv');
  await salirDelGrupo('grupo-2', como);
  expect(grupo()).toBeUndefined();
}

export async function anaLoVuelveASumar(): Promise<void> {
  tomar('ana');
  await drainGroup('grupo-2', ANA.id, 'd-ana', 0);
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  useGroupStore.getState().updateGroup('grupo-2', { miembros: conAlta(grupo(), INVITADO.id, syncedNow() + 1).miembros });
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  await anaReenvia();
}

export function noVolvio(): void {
  expect(tieneElGrupo()).toBe(false);
  expect(grupo()).toBeUndefined();
}

/**
 * Pasos de «sacado o salido, y vuelve con un link» (T-382). Quien lo use declara
 * los `jest.mock` con `buzonDeContacto`.
 */
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { reintentarPublicacionesPendientes, syncableGroupIds } from '@/src/sync/motor/agendaDePublicacion';
import { marcarPublicacionPendiente } from '@/src/sync/motor/publicacionPendiente';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { publishClaim, processInvite, processAllInvites } from '@/src/sync/invitaciones/inviteEngine';
import { createInvite, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { salirDelGrupo, completarSalidasPendientes } from '@/src/services/salirDelGrupo';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { ensureIdentity, saveInvite, listPendingJoins } from '@/src/store/identityStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { syncedNow } from '@/src/utils/syncedClock';
import {
  ANA, INVITADO, CLAVE, buzon, reiniciarTelefonos, tomar, entrar, grupo, asentarMarcas,
} from '@/src/test-utils/dosTelefonosDeContacto';

export const cortes = buzon as typeof buzon & { corte?: { topic: string; seq: number }; grandes: Set<string> };
export const reloj = { salto: 0 };
const ahoraReal = Date.now.bind(Date);
/** Cada test arranca en blanco. */
export function empezarReingreso(): void {
  reloj.salto = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + reloj.salto);
  cortes.corte = undefined;
  cortes.grandes.clear();
  reiniciarTelefonos();
  tokenViejo = undefined;
}

export const G = 'grupo-2';
export const HORA = 60 * 60 * 1000;
export const topicDelGrupo = () => deriveTopic(fromHex(CLAVE), 1);
export const gasto = (id: string, quien: string) => ({
  id, groupId: G, description: id, amount: 100, currency: 'ARS',
  paidById: quien, splits: [{ userId: quien, amount: 100 }], splitMode: 'equal', category: 'food',
  date: 1, createdAt: 1, createdById: quien, updatedAt: syncedNow(), isDeleted: false,
}) as never;
export const tiene = (id: string) => useExpenseStore.getState().expenses.some(e => e.id === id);

/** Lo que hace el arranque: invitaciones, grupos, llegadas, lo adoptado y lo sin publicar. */
export async function abrirApp(quien: 'ana' | 'inv'): Promise<void> {
  tomar(quien);
  const adoptados = await processAllInvites(`d-${quien}`);
  for (const id of syncableGroupIds()) await drainNow(id);
  await drainContactsNow(async () => {});
  for (const id of adoptados) await drainNow(id);
  await completarSalidasPendientes();
  await reintentarPublicacionesPendientes();
  await asentarMarcas();
}

export async function anaArma(): Promise<void> {
  tomar('ana');
  useGroupStore.getState().addGroup({
    id: G, name: 'Asado', memberIds: [ANA.id], miembros: { [ANA.id]: { estado: 'in', at: 1 } },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: G, key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
  await drainNow(G);
  await publishToGroup(G, ANA.id, 'd-ana');
}

let links = 0;

export function anaCreaLink(): GroupInvite {
  tomar('ana');
  // El azar de mentira de los tests termina repitiendo: cada link, su token.
  const invite = { ...createInvite(G, 'Asado', ensureIdentity().publicKey), token: (++links).toString(16).padStart(64, '0') };
  saveInvite(invite);
  return invite;
}

/** Beto toca «Unirme» y Ana lo admite. Queda en la mano el teléfono de Beto. */
export async function pideYLoAdmiten(invite: GroupInvite): Promise<void> {
  tomar('inv');
  entrar(INVITADO);
  expect(await publishClaim(invite, 'd-inv')).toBe(true);
  tomar('ana');
  await processInvite(invite, 'd-ana');
  expect(grupo().memberIds).toContain(INVITADO.id);
  tomar('inv');
}

/** La pantalla del link: canjea y, si entró, baja el grupo. */
export async function canjea(invite: GroupInvite): Promise<string[]> {
  const adoptados = await processInvite(invite, 'd-inv');
  if (adoptados.length > 0) await drainNow(G);
  await asentarMarcas();
  return adoptados;
}

export let tokenViejo: GroupInvite | undefined;

export async function entraPorPrimeraVez(): Promise<GroupInvite> {
  await anaArma();
  const invite = anaCreaLink();
  tokenViejo = invite;
  await pideYLoAdmiten(invite);
  expect(await canjea(invite)).toEqual([G]);
  expect(grupo().memberIds).toContain(INVITADO.id);
  await abrirApp('inv');
  await abrirApp('ana');
  return invite;
}

export async function anaLoSacaYCarga(): Promise<void> {
  tomar('ana');
  reloj.salto += 1000;
  expect(expulsar(G, INVITADO.id, syncedNow())).toBe('ok');
  useExpenseStore.getState().addExpense(gasto('mientras-afuera', ANA.id));
  await publishToGroup(G, ANA.id, 'd-ana');
}

export async function expulsadoConLinkNuevo(): Promise<GroupInvite> {
  await entraPorPrimeraVez();
  await anaLoSacaYCarga();
  await abrirApp('inv');
  expect(grupo().memberIds).not.toContain(INVITADO.id);
  reloj.salto += 1000;
  const nuevo = anaCreaLink();
  await pideYLoAdmiten(nuevo);
  return nuevo;
}

export function veElGrupoCompleto(): void {
  expect(grupo().memberIds).toContain(INVITADO.id);
  expect(syncableGroupIds()).toContain(G);
  expect(tiene('mientras-afuera')).toBe(true);
}

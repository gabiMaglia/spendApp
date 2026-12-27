/**
 * Cuatro personas (A crea el grupo) sobre el motor real. Cada test que lo use
 * declara sus `jest.mock` del buzón, la sesión, los avisos y la cola.
 */
import { tel, parar, user, kill, borrarMundo } from './telefonos';
import { vaciarBuzon } from './buzon';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import type { Expense } from '@/src/types/models';
import { useUserStore } from '@/src/store/userStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useAuthStore } from '@/src/store/authStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { myContactCard, savePeerFromCard } from '@/src/sync/contactos/contactChannel';
import { startRelay, stopRelay, announceGroupToContacts, __resetReenvioClaves, cancelPendingPublishes } from '@/src/sync/motor/relayEngine';
import { reintentarPublicacionesPendientes, __resetReintentos } from '@/src/sync/motor/agendaDePublicacion';
import { olvidarPausaPorRitmo } from '@/src/sync/invitaciones/enviarUnaVez';
import { conAlta } from '@/src/algorithms/roster';
import { olvidarFallosDeAplicacion } from '@/src/sync/nucleo/drainFailures';
import { syncedNow } from '@/src/utils/syncedClock';

export const G = '11111111-1111-4111-8111-111111111111';
export const ID: Record<string, string> = Object.fromEntries(['A', 'B', 'C', 'D'].map((x, i) =>
  [x, `${x.toLowerCase().repeat(8)}-1111-4111-8111-111111111111`.replace(/[^0-9a-f-]/g, String(i))]));
export const jobs: Promise<unknown>[] = [];
export const esperarCola = async () => { while (jobs.length) await jobs.shift(); };
export const en = (x: string) => tel(ID[x]!);
export const grupo = () => useGroupStore.getState().getById(G);
export const miembro = (x: string) => !!grupo()?.memberIds.includes(ID[x]!);
export const gastos = () => useExpenseStore.getState().expenses.filter(e => e.groupId === G).map(e => e.description).sort();

export function crearGrupo() {
  en('A');
  useUserStore.getState().mergeUsers([user(ID.A!)]);
 useGroupStore.getState().addGroup({ id: G, name: 'Viaje', currency: 'USD', memberIds: [ID.A!], miembros: { [ID.A!]: { estado: 'in', at: 1 } }, createdById: ID.A!, createdAt: 1, updatedAt: 1, isDeleted: false });
  useGroupKeyStore.getState().ensureKey(G);
}
export function contactos(x: string, y: string) {
  en(x); const cx = myContactCard()!;
  en(y); const cy = myContactCard()!;
  savePeerFromCard(cx.userId, { secret: cx.contactSecret, wrapPublicKey: cx.wrapPublicKey, identityPublicKey: cx.identityPublicKey });
  en(x); savePeerFromCard(cy.userId, { secret: cy.contactSecret, wrapPublicKey: cy.wrapPublicKey, identityPublicKey: cy.identityPublicKey });
}
let n = 0;
export function gasto() {
  const me = useAuthStore.getState().currentUser!.id;
  const now = syncedNow(); n++;
  const desc = 'g' + String(n).padStart(3, '0');
  useExpenseStore.getState().addExpense({ id: n.toString(16).padStart(8, '0') + '-2222-4111-8111-111111111111', groupId: G, description: desc, amount: 100, currency: 'USD', paidById: me, splitMode: 'equal', splits: [{ userId: me, amount: 100 }], category: 'other', date: now, createdAt: now, createdById: me, updatedAt: now, isDeleted: false } as Expense);
  return desc;
}
/** Deja el mundo y el buzón en blanco. */
export function empezar(): void {
  borrarMundo(); vaciarBuzon(); jobs.length = 0; n = 0;
}
export async function sumarPorContacto(x: string) {
  const g = grupo()!;
  useGroupStore.getState().updateGroup(G, { miembros: conAlta(g, ID[x]!, syncedNow()).miembros });
  await announceGroupToContacts(G);
  await esperarCola();
}
/** Abrir la app: arranque real completo (invitaciones, contactos, drenaje, reenvío) + reintentos. */
export async function abrir(reiniciada = true) {
  // Arranque en frío: lo que vive sólo en memoria no sobrevive.
  if (reiniciada) { __resetReenvioClaves(); olvidarFallosDeAplicacion(); }
  olvidarPausaPorRitmo();
  await startRelay(); await esperarCola(); stopRelay();
  cancelPendingPublishes(); __resetReintentos(); await reintentarPublicacionesPendientes(); await esperarCola();
  flushScopedWrites();
}
export { parar, kill };

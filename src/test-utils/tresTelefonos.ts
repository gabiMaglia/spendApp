/**
 * Varios teléfonos sobre un proceso, con almacenamiento aislado y el buzón de
 * `buzonFalso`.
 * (Del arnés de la auditoría final, SYN-F5.)
 */
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore, groupKeyBytes } from '@/src/store/groupKeyStore';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { flushScopedWrites, discardScopedWrites, liberarScope } from '@/src/store/userScope';
import { olvidarGeneraciones } from '@/src/sync/motor/pendingDrain';
import { olvidarVersionesDePublicacion } from '@/src/sync/motor/publicacionPendiente';
import {
  startRelay, stopRelay, publishNow, announceGroupToContacts, __resetReenvioClaves,
  cancelPendingPublishes, cancelPendingDrains,
} from '@/src/sync/motor/relayEngine';
import { reintentarPublicacionesPendientes, __resetReintentos } from '@/src/sync/motor/agendaDePublicacion';
import { olvidarPausaPorRitmo } from '@/src/sync/invitaciones/enviarUnaVez';
import { myContactCard, savePeerFromCard } from '@/src/sync/contactos/contactChannel';
import { reloadRecordHealth } from '@/src/sync/confianza/recordHealth';
import { recargarAlias } from '@/src/store/identityAlias';
import { bucketsAbiertos } from '@/src/utils/createStorage';
import { conAlta } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { M } from './buzonFalso';

export { M };

/** Trabajos que la cola del motor dejó corriendo. */
export const trabajos: Promise<unknown>[] = [];
export const esperarCola = async () => { while (trabajos.length) await trabajos.shift(); };

export const G = '11111111-1111-4111-8111-111111111111';
export const ID = {
  A: 'aaaaaaaa-1111-4111-8111-111111111111',
  B: 'bbbbbbbb-1111-4111-8111-111111111111',
  C: 'cccccccc-1111-4111-8111-111111111111',
  D: 'dddddddd-1111-4111-8111-111111111111',
};
type Quien = keyof typeof ID;

export const usuario = (id: string, name = id) =>
  ({ id, name, email: '', authProvider: 'google' as const, createdAt: 1, updatedAt: 1, isDeleted: false });

type Foto = Map<string, Map<string, { s?: string; b?: boolean }>>;
const fotos = new Map<string, Foto>();
const nombres = new Map<string, string>();
let actual = '';

function sacar(): Foto {
  const f: Foto = new Map();
  for (const [id, b] of bucketsAbiertos()) {
    f.set(id, new Map(b.getAllKeys().map(k => [k, { s: b.getString(k), b: b.getBoolean(k) }])));
  }
  return f;
}
function poner(f: Foto | undefined) {
  for (const [id, b] of bucketsAbiertos()) {
    for (const k of b.getAllKeys()) b.delete(k);
    for (const [k, v] of f?.get(id) ?? []) {
      if (v.s !== undefined) b.set(k, v.s); else if (v.b !== undefined) b.set(k, v.b);
    }
  }
}
function hidratar() {
  olvidarGeneraciones(); olvidarVersionesDePublicacion(); __resetReintentos(); recargarAlias();
  for (const s of [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useCommentStore, useRecurringStore, usePersonalStore, useArchiveStore, useGroupKeyStore]) {
    (s.getState() as unknown as { hydrate: () => void }).hydrate();
  }
  reloadRecordHealth();
}
export function parar() { cancelPendingPublishes(); cancelPendingDrains(); }

/** Cambia de teléfono, con su cuenta adentro. */
export function en(x: Quien) {
  const uid = ID[x];
  if (actual === uid) return;
  if (actual) { parar(); flushScopedWrites(); fotos.set(actual, sacar()); }
  actual = uid;
  useAuthStore.setState({ currentUser: null });
  poner(fotos.get(uid));
  useAuthStore.setState({ currentUser: usuario(uid, nombres.get(uid)) });
  bucketsAbiertos().get('groupkeys')!.set('device_id', 'dev_' + uid);
  hidratar();
}

/** Otra cuenta entra en el mismo teléfono: mismo aparato, otro scope. */
export function cambiarCuenta(x: Quien) {
  parar(); flushScopedWrites();
  liberarScope(ID[x]);
  useAuthStore.setState({ currentUser: usuario(ID[x], nombres.get(ID[x])) });
  hidratar();
}

/** Abrir la app: arranque completo y reintentos de publicación. */
export async function abrir() {
  __resetReenvioClaves();
  olvidarPausaPorRitmo();
  await startRelay(); await esperarCola(); stopRelay();
  cancelPendingPublishes(); __resetReintentos(); await reintentarPublicacionesPendientes(); await esperarCola();
  flushScopedWrites();
}

export async function publicar() {
  await publishNow(G);
  flushScopedWrites();
}

export const grupo = () => useGroupStore.getState().getById(G);
export const gastos = () =>
  useExpenseStore.getState().expenses.filter(e => e.groupId === G).map(e => e.description).sort();

let n = 0;
export function gasto() {
  const me = useAuthStore.getState().currentUser!.id;
  const now = syncedNow(); n++;
  const desc = 'g' + n;
  useExpenseStore.getState().addExpense({
    id: n.toString(16).padStart(8, '0') + '-2222-4111-8111-111111111111', groupId: G, description: desc,
    amount: 100, currency: 'USD', paidById: me, splitMode: 'equal', splits: [{ userId: me, amount: 100, isPaid: false }],
    category: 'other', date: now, createdAt: now, createdById: me, updatedAt: now, isDeleted: false,
  });
  return desc;
}

export function contactos(x: Quien, y: Quien) {
  en(x); const cx = myContactCard()!;
  en(y); const cy = myContactCard()!;
  savePeerFromCard(cx.userId, { secret: cx.contactSecret, wrapPublicKey: cx.wrapPublicKey, identityPublicKey: cx.identityPublicKey });
  en(x); savePeerFromCard(cy.userId, { secret: cy.contactSecret, wrapPublicKey: cy.wrapPublicKey, identityPublicKey: cy.identityPublicKey });
}

export async function sumarPorContacto(x: Quien) {
  useGroupStore.getState().updateGroup(G, { miembros: conAlta(grupo()!, ID[x], syncedNow()).miembros });
  await announceGroupToContacts(G);
  await esperarCola();
}

/** A, B y C en un grupo, al día. A carga un gasto que nadie leyó todavía. */
export async function grupoConGastoSinLeer(nombreDeA: string) {
  parar(); discardScopedWrites(); actual = ''; fotos.clear(); nombres.set(ID.A, nombreDeA); trabajos.length = 0;
  useAuthStore.setState({ currentUser: null }); poner(undefined);
  Object.assign(M, { box: [], seq: 0, falla: null, cortarAlPurgar: false, purgaFalla: false, intentos: 0, cupo: Infinity, cuentasBorradas: 0, purgaDe: ID.A });
  en('A');
  useUserStore.getState().mergeUsers([usuario(ID.A, nombreDeA)]);
  const temaDelGrupo = () => deriveTopic(groupKeyBytes(G)!, useGroupKeyStore.getState().keys[0]!.epoch);
  useGroupStore.getState().addGroup({
    id: G, name: 'Viaje', currency: 'USD', memberIds: [ID.A], miembros: { [ID.A]: { estado: 'in', at: 1 } },
    createdById: ID.A, createdAt: 1, updatedAt: 1, isDeleted: false,
  });
  useGroupKeyStore.getState().ensureKey(G);
  contactos('A', 'B'); contactos('A', 'C');
  await sumarPorContacto('B'); await sumarPorContacto('C'); await abrir();
  for (const x of ['B', 'C', 'A', 'B', 'C'] as const) { en(x); await abrir(); }
  en('A');
  const desc = gasto();
  await publicar();
  return { desc, topic: await temaDelGrupo() };
}

/** Varios teléfonos en un proceso: cada uno con sus buckets enteros. */
// La app registra acá los ganchos del motor (salidas pendientes, traspaso).
import '@/src/store/session';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites, discardScopedWrites } from '@/src/store/userScope';
import { olvidarGeneraciones } from '@/src/sync/motor/pendingDrain';
import { olvidarVersionesDePublicacion } from '@/src/sync/motor/publicacionPendiente';
import { cancelPendingPublishes, cancelPendingDrains } from '@/src/sync/motor/relayEngine';
import { __resetReintentos } from '@/src/sync/motor/agendaDePublicacion';
import { reloadRecordHealth } from '@/src/sync/confianza/recordHealth';
import { recargarAlias } from '@/src/store/identityAlias';
import { bucketsAbiertos } from '@/src/utils/createStorage';
import type { User } from '@/src/types/models';

type Foto = Map<string, Map<string, { s?: string; b?: boolean }>>;
const fotos: Record<string, Foto> = {};
let actual = '';

export const user = (id: string): User => ({ id, name: id, email: '', authProvider: 'guest', createdAt: 1, updatedAt: 1, isDeleted: false });

function sacar(): Foto {
  const f: Foto = new Map();
  for (const [id, b] of bucketsAbiertos()) {
    const m = new Map<string, { s?: string; b?: boolean }>();
    for (const k of b.getAllKeys()) m.set(k, { s: b.getString(k), b: b.getBoolean(k) });
    f.set(id, m);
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
export function hydrateAll() {
  olvidarGeneraciones(); olvidarVersionesDePublicacion(); __resetReintentos(); recargarAlias();
  for (const s of [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useCommentStore, useRecurringStore, usePersonalStore, useArchiveStore, useGroupKeyStore]) (s.getState() as { hydrate: () => void }).hydrate();
  reloadRecordHealth();
}
export function parar() { cancelPendingPublishes(); cancelPendingDrains(); }
/** Cambia de teléfono. */
export function tel(uid: string) {
  if (actual === uid) return;
  if (actual) { parar(); flushScopedWrites(); fotos[actual] = sacar(); }
  actual = uid;
  useAuthStore.setState({ currentUser: null });
  poner(fotos[uid]);
  useAuthStore.setState({ currentUser: user(uid) });
  bucketsAbiertos().get('groupkeys')!.set('device_id', 'dev_' + uid);
  hydrateAll();
  // Como al entrar en la app: cada teléfono tiene su propio perfil, y viaja.
  if (!useUserStore.getState().getUserById(uid)) useUserStore.getState().addOrUpdateUser(user(uid));
}
export function kill() {
  parar(); discardScopedWrites(); hydrateAll();
}
export function borrarMundo() {
  parar(); discardScopedWrites(); actual = '';
  for (const k of Object.keys(fotos)) delete fotos[k];
  useAuthStore.setState({ currentUser: null });
  poner(undefined);
}

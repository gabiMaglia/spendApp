/** T-346: datos y pasos de las pruebas de restaurar. Cada suite mockea el motor. */
import { buildBackup, serializeBackup, parseBackup, applyBackup } from '@/src/services/backup';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useAuthStore } from '@/src/store/authStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { recargarAlias } from '@/src/store/identityAlias';
import { limpiarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { Expense, Group, User } from '@/src/types/models';

export const YO = 'yo';
export const persona = (id: string, name = id, updatedAt = 1) =>
  ({ id, name, email: '', authProvider: 'google', createdAt: 1, updatedAt, isDeleted: false }) as User;

export function grupo(id: string, miembros: string[] = [YO, 'ana'], over: Partial<Group> = {}): Group {
  return {
    id, name: id, currency: 'ARS', createdById: YO, createdAt: 1, updatedAt: 1, isDeleted: false,
    miembros: Object.fromEntries(miembros.map(m => [m, { estado: 'in', at: 1 }])),
    memberIds: miembros, ...over,
  } as Group;
}
export const gasto = (id: string, groupId: string, over: Partial<Expense> = {}): Expense => ({
  id, groupId, description: id, amount: 1000, currency: 'ARS', paidById: YO,
  splits: [{ userId: 'ana', amount: 1000, isPaid: false }], splitMode: 'custom', category: 'other',
  date: 1, createdAt: 1, createdById: YO, updatedAt: 1, isDeleted: false, ...over,
} as Expense);
export const pago = (id: string, groupId: string) => ({
  id, groupId, fromUserId: 'ana', toUserId: YO, amount: 100, currency: 'ARS', date: 1,
  createdAt: 1, createdById: YO, updatedAt: 1, isDeleted: false,
}) as never;
export const plantilla = (id: string, groupId: string) => ({
  id, groupId, description: id, amount: 100, currency: 'ARS', paidById: YO, splitMode: 'equal',
  memberIds: [YO, 'ana'], category: 'other', rule: { frequency: 'monthly', interval: 1, startDate: Date.now() + 9e9 },
  lastMaterializedAt: null, isActive: true, createdAt: 1, createdById: YO, updatedAt: 1, isDeleted: false,
}) as never;
export const comentario = (id: string, expenseId: string) =>
  ({ id, expenseId, authorId: 'ana', text: id, createdAt: 1, updatedAt: 1, isDeleted: false }) as never;

/** Un grupo completo, como lo dejaría la app. */
export async function sembrar(id: string, miembros?: string[]): Promise<void> {
  useGroupStore.getState().mergeGroups([grupo(id, miembros)]);
  useExpenseStore.getState().mergeExpenses([gasto(`${id}-e`, id), gasto(`${id}-borrado`, id, { isDeleted: true })]);
  usePaymentStore.getState().mergePayments([pago(`${id}-p`, id)]);
  useRecurringStore.getState().mergeRecurring([plantilla(`${id}-r`, id)]);
  useCommentStore.getState().mergeComments([comentario(`${id}-c`, `${id}-e`)]);
  useGroupKeyStore.getState().adoptKeys([{ groupId: id, key: id.charCodeAt(0).toString(16).padStart(2, '0').repeat(32), epoch: 1 }]);
  await new Promise(r => setTimeout(r, 20)); // `adoptKeys` marca el drenaje sin esperar
  limpiarPendienteDeDrenaje(id);
}

/** Todo lo que el teléfono tiene de un grupo. */
export function foto(id: string) {
  const gastos = useExpenseStore.getState().expenses.filter(e => e.groupId === id);
  return {
    grupo: useGroupStore.getState().getById(id),
    gastos,
    pagos: usePaymentStore.getState().payments.filter(p => p.groupId === id),
    recurrentes: useRecurringStore.getState().recurring.filter(r => r.groupId === id),
    comentarios: useCommentStore.getState().comments.filter(c => gastos.some(e => e.id === c.expenseId)),
    clave: useGroupKeyStore.getState().getKey(id),
    archivado: useArchiveStore.getState().archiveReason(id),
  };
}

export const exportar = () => serializeBackup(buildBackup());
export const restaurar = (archivo: string) => applyBackup(parseBackup(archivo));
export const publicados = () => (schedulePublish as jest.Mock).mock.calls.map(c => c[0]);

export const deudas = (id: string) => {
  const g = useGroupStore.getState().getById(id)!;
  const libro = libroDeDeudas(g, {
    groups: useGroupStore.getState().groups,
    expenses: useExpenseStore.getState().expenses,
    payments: usePaymentStore.getState().payments,
  });
  return deudasDelGrupo(libro.expenses, libro.payments, g.memberIds).map(d => `${d.deudor}>${d.acreedor}:${d.monto}`);
};
export const activas = () => useRecurringStore.getState().recurring.filter(r => !r.isDeleted).map(r => r.groupId);

export async function traspasar() {
  const nuevo = traspasarGrupo(useGroupStore.getState().getById('viejo')!, 'Saldo anterior', YO);
  await new Promise(r => setTimeout(r, 20));
  return nuevo.id;
}

/** Teléfono limpio, con mi perfil y el de Ana. */
export function prepararTelefono(): void {
  flushScopedWrites();
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  useAuthStore.setState({ currentUser: persona(YO) });
  for (const s of [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useRecurringStore, useCommentStore, useGroupKeyStore, useArchiveStore]) {
    (s.getState() as { hydrate: () => void }).hydrate();
  }
  usePersonalStore.setState({ entries: [] });
  recargarAlias();
  useUserStore.getState().mergeUsers([persona(YO), persona('ana', 'Ana')]);
  jest.clearAllMocks();
}

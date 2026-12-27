/**
 * T-346: restaurar conserva los grupos que no están en el archivo (creados, o a
 * los que se entró, después de exportarlo). Acá se decide qué del teléfono se
 * queda y qué del archivo no puede caerle encima.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { expensePayers } from '@/src/algorithms/payers';
import type { Group } from '@/src/types/models';
import type { BackupFile } from './backupFormato';

export function separarLoConservado(backup: BackupFile) {
  const enArchivo = new Set(backup.groups.map(g => g.id));
  const locales = useGroupStore.getState().groups;
  const groups = locales.filter(g => !enArchivo.has(g.id));
  const ids = new Set(groups.map(g => g.id));

  // Un traspaso hecho después de exportar: la marca no se borra nunca (como en
  // el merge) y las plantillas que se mudaron siguen canceladas.
  const marcas = new Map(locales.filter(g => g.supersededByGroupId).map(g => [g.id, g.supersededByGroupId]));
  const delArchivo: Group[] = backup.groups.map(g =>
    !g.supersededByGroupId && marcas.has(g.id) ? { ...g, supersededByGroupId: marcas.get(g.id) } : g);
  const mudadas = new Set(delArchivo.filter(g => ids.has(g.supersededByGroupId ?? '')).map(g => g.id));

  const expenses = useExpenseStore.getState().expenses.filter(e => ids.has(e.groupId));
  const gastos = new Set(expenses.map(e => e.id));
  const payments = usePaymentStore.getState().payments.filter(p => ids.has(p.groupId));
  const recurring = useRecurringStore.getState().recurring
    .filter(r => ids.has(r.groupId) || (r.isDeleted && mudadas.has(r.groupId)));
  const comments = useCommentStore.getState().comments.filter(c => gastos.has(c.expenseId));

  const personas = new Set([
    ...groups.flatMap(g => [...Object.keys(g.miembros ?? {}), ...g.memberIds, g.createdById]),
    ...expenses.flatMap(e => [e.createdById, ...expensePayers(e).map(p => p.userId), ...e.splits.map(s => s.userId)]),
    ...payments.flatMap(p => [p.fromUserId, p.toUserId]),
    ...comments.map(c => c.authorId),
  ]);
  // Mi perfil vuelve al del archivo, como el resto de lo mío.
  const yo = useAuthStore.getState().currentUser?.id;
  if (backup.users.some(u => u.id === yo)) personas.delete(yo!);
  const users = useUserStore.getState().users.filter(u => personas.has(u.id));
  const conservados = new Set(users.map(u => u.id));

  // Nada del archivo entra en un grupo conservado ni pisa un registro suyo: un
  // archivo ajeno o editado escribiría en un grupo que no es el suyo.
  const propios = new Set([...expenses, ...payments, ...recurring, ...comments].map(r => r.id));
  const entra = (r: { id: string; groupId: string }) => !ids.has(r.groupId) && !propios.has(r.id);

  return {
    ids,
    personas,
    conservado: { groups, expenses, payments, recurring, comments, users },
    archivo: {
      groups: delArchivo,
      expenses: backup.expenses.filter(entra),
      payments: backup.payments.filter(entra),
      recurring: (backup.recurring ?? []).filter(entra),
      comments: (backup.comments ?? []).filter(c => !gastos.has(c.expenseId) && !propios.has(c.id)),
      users: backup.users.filter(u => !conservados.has(u.id)),
    },
  };
}

/** El archivado del respaldo, más el de los grupos conservados. */
export function archivadoCon(
  ids: ReadonlySet<string>, archivo: NonNullable<BackupFile['archived']>,
): NonNullable<BackupFile['archived']> {
  const { archivedIds, reasons } = useArchiveStore.getState();
  const mios = archivedIds.filter(id => ids.has(id));
  return {
    ids: [...new Set([...archivo.ids.filter(id => !ids.has(id)), ...mios])],
    reasons: { ...archivo.reasons, ...Object.fromEntries(mios.map(id => [id, reasons[id]!])) },
  };
}

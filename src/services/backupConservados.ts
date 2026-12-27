/**
 * T-346: restaurar conserva los grupos que no están en el archivo (creados, o a
 * los que se entró, después de exportarlo); con un respaldo ajeno, todos los
 * míos. Acá se decide qué del teléfono se queda y qué del archivo no puede
 * caerle encima.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { esYo } from '@/src/store/identityAlias';
import { expensePayers } from '@/src/algorithms/payers';
import type { Group } from '@/src/types/models';
import type { BackupFile } from './backupFormato';

/** De otra cuenta. Un v1 no dice de quién es y no cuenta como ajeno. */
export function esRespaldoAjeno(backup: BackupFile): boolean {
  return backup.ownerId !== undefined && !esYo(backup.ownerId);
}

/**
 * Los que el archivo no toca. Incluye toda la cadena de grupos anteriores
 * (traspaso) que ya lo eran en el teléfono: su saldo es parte del conservado.
 */
function gruposConservados(backup: BackupFile, locales: readonly Group[]): Group[] {
  const enArchivo = new Set(backup.groups.map(g => g.id));
  const ajeno = esRespaldoAjeno(backup);
  const ids = new Set(locales.filter(g => ajeno || !enArchivo.has(g.id)).map(g => g.id));
  const anterior = (g: Group) => !ids.has(g.id) && ids.has(g.supersededByGroupId ?? '');
  for (let nuevos = locales.filter(anterior); nuevos.length > 0; nuevos = locales.filter(anterior)) {
    for (const g of nuevos) ids.add(g.id);
  }
  return locales.filter(g => ids.has(g.id));
}

export function separarLoConservado(backup: BackupFile) {
  const locales = useGroupStore.getState().groups;
  const groups = gruposConservados(backup, locales);
  const ids = new Set(groups.map(g => g.id));

  // La marca local no se borra ni se pisa (como en el merge). La del archivo no
  // puede apuntar a un conservado: sumaría su deuda ahí, y el respaldo no va
  // firmado. Las relaciones que ya estaban son de grupos conservados.
  const marcas = new Map(locales.filter(g => g.supersededByGroupId).map(g => [g.id, g.supersededByGroupId]));
  const delArchivo: Group[] = backup.groups.filter(g => !ids.has(g.id)).map(g => ({
    ...g,
    supersededByGroupId: marcas.get(g.id)
      ?? (ids.has(g.supersededByGroupId ?? '') ? undefined : g.supersededByGroupId),
  }));

  const expenses = useExpenseStore.getState().expenses.filter(e => ids.has(e.groupId));
  const gastos = new Set(expenses.map(e => e.id));
  const payments = usePaymentStore.getState().payments.filter(p => ids.has(p.groupId));
  const recurring = useRecurringStore.getState().recurring.filter(r => ids.has(r.groupId));
  const comments = useCommentStore.getState().comments.filter(c => gastos.has(c.expenseId));

  const personas = new Set([
    ...groups.flatMap(g => [...Object.keys(g.miembros ?? {}), ...g.memberIds, g.createdById]),
    ...expenses.flatMap(e => [e.createdById, ...expensePayers(e).map(p => p.userId), ...e.splits.map(s => s.userId)]),
    ...payments.flatMap(p => [p.fromUserId, p.toUserId]),
    ...comments.map(c => c.authorId),
  ]);
  // Mi perfil vuelve al del archivo, como el resto de lo mío; si es ajeno, no.
  const ajeno = esRespaldoAjeno(backup);
  const yo = useAuthStore.getState().currentUser?.id;
  if (yo && ajeno) personas.add(yo);
  else if (backup.users.some(u => u.id === yo)) personas.delete(yo!);
  // Con un ajeno se quedan todos mis perfiles, también los de fuera de un grupo.
  const users = useUserStore.getState().users.filter(u => ajeno || personas.has(u.id));
  const mios = new Set(users.map(u => u.id));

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
      users: backup.users.filter(u => !personas.has(u.id) && !mios.has(u.id)),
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

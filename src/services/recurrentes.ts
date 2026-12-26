import { marcaAlReanudar } from '@/src/algorithms/recurrentes';
import { mismaPersona } from '@/src/store/identityAlias';
import { useAuthStore } from '@/src/store/authStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { syncedNow } from '@/src/utils/syncedClock';
import type { RecurringExpense } from '@/src/types/models';

/**
 * Acciones sobre una plantilla recurrente (T-312).
 *
 * Pausar y reanudar: sólo quien la creó, porque `isActive` va firmado y el
 * cambio de otro no le gana al merge de nadie. Cancelar: cualquier miembro.
 */

export function puedePausar(t: RecurringExpense, userId: string): boolean {
  return mismaPersona(t.createdById, userId);
}

function publicar(t: RecurringExpense) {
  if (t.groupId !== '') schedulePublish(t.groupId);
}

function propia(id: string): RecurringExpense | undefined {
  const t = useRecurringStore.getState().getById(id);
  const yo = useAuthStore.getState().currentUser?.id;
  return t && !t.isDeleted && yo && puedePausar(t, yo) ? t : undefined;
}

/** `false` = no se guardó (no es el creador, o no se pudo firmar). */
export function pausarRecurrente(id: string): boolean {
  const t = propia(id);
  if (!t || !useRecurringStore.getState().updateRecurring(id, { isActive: false })) return false;
  publicar(t);
  return true;
}

/** Sigue desde hoy: las cuotas del tiempo pausado no se crean. */
export function reanudarRecurrente(id: string): boolean {
  const t = propia(id);
  if (!t) return false;
  const ahora = syncedNow();
  const guardado = useRecurringStore.getState().updateRecurring(id, {
    isActive: true,
    lastMaterializedAt: marcaAlReanudar(t, ahora),
    ...(t.rev !== undefined ? { pausas: [...(t.pausas ?? []), { desde: t.rev, hasta: ahora }] } : {}),
  });
  if (guardado) publicar(t);
  return guardado;
}

/** Deja de repetir. Las cuotas ya creadas no se tocan. */
export function cancelarRecurrente(id: string): void {
  const t = useRecurringStore.getState().getById(id);
  if (!t || t.isDeleted) return;
  useRecurringStore.getState().removeRecurring(id);
  publicar(t);
}

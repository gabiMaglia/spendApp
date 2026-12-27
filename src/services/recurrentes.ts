import { applyDueRecurring } from '@/src/store/session';
import { recordError } from '@/src/services/errorLog';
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

/**
 * Lo ya vencido se crea antes de frenar: sin esto esa cuota se perdía, porque
 * las plantillas sólo se materializan al abrir la app. A ese grupo no le corre
 * el tope: frenada la plantilla, lo que esperaba no se crea más (T-369).
 */
function crearLoVencido(id: string) {
  // Si falla, frenar igual: es lo que pidió el usuario (T-336).
  try {
    applyDueRecurring(undefined, useRecurringStore.getState().getById(id)?.groupId);
  } catch (e) {
    recordError({ message: `applyDueRecurring al frenar: ${(e as Error)?.message ?? 'error'}`, fatal: false });
  }
}

/** `false` = no se guardó (no es el creador, o no se pudo firmar). */
export function pausarRecurrente(id: string): boolean {
  if (!propia(id)) return false;
  crearLoVencido(id);
  const t = propia(id);
  if (!t || !useRecurringStore.getState().updateRecurring(id, { isActive: false })) return false;
  publicar(t);
  return true;
}

/** Sigue desde ahora: las cuotas del tiempo pausado no se crean. */
export function reanudarRecurrente(id: string): boolean {
  const t = propia(id);
  if (!t) return false;
  const guardado = useRecurringStore.getState().updateRecurring(id, {
    isActive: true,
    lastMaterializedAt: Math.max(t.lastMaterializedAt ?? 0, syncedNow()),
  });
  if (guardado) publicar(t);
  return guardado;
}

/** Deja de repetir. Las cuotas ya creadas no se tocan. */
export function cancelarRecurrente(id: string): void {
  crearLoVencido(id);
  const t = useRecurringStore.getState().getById(id);
  if (!t || t.isDeleted) return;
  useRecurringStore.getState().removeRecurring(id);
  publicar(t);
}

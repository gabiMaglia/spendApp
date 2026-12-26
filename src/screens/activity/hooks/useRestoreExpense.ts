import { useCallback } from 'react';
import { useCommentStore } from '@/src/store/commentStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import type { User } from '@/src/types/models';

/**
 * Callback ESTABLE (PO 2026-09-22, rendimiento en gama baja — mismo patrón
 * que `GroupRow`/`ContactRow`/`EntryRow`): antes era una función inline
 * pasada directo por prop, así que envolver `EventRow` en `React.memo` no
 * servía de nada.
 */
export function useRestoreExpense(currentUser: User | null): (expenseId: string) => void {
  const updateExpense = useExpenseStore(st => st.updateExpense);

  return useCallback((expenseId: string) => {
    const gasto = useExpenseStore.getState().expenses.find(e => e.id === expenseId);
    if (!gasto || !currentUser) return;
    const restaurado = updateExpense(expenseId, {
      isDeleted: false,
      // T-186: etiqueta LWW sin firma para que Actividad muestre quién
      // restauró, sin depender de ningún voto (el modo «con acuerdo» se sacó).
      restoredById: currentUser.id,
    });
    if (restaurado && gasto.isDeleted) {
      useCommentStore.getState().restoreForExpense(expenseId, gasto.updatedAt);
    }
  }, [currentUser, updateExpense]);
}

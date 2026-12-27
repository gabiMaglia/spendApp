import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAvisoDeSaldoSinCobrar } from '@/src/hooks/useAvisoDeSaldoSinCobrar';
import { rechazaCambios } from '@/src/services/grupoCerrado';
import { useCommentStore } from '@/src/store/commentStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import type { Expense, User } from '@/src/types/models';

/**
 * Callback ESTABLE (PO 2026-09-22, rendimiento en gama baja — mismo patrón
 * que `GroupRow`/`ContactRow`/`EntryRow`): antes era una función inline
 * pasada directo por prop, así que envolver `EventRow` en `React.memo` no
 * servía de nada.
 */
export function useRestoreExpense(
  currentUser: User | null,
): (expenseId: string, cambios?: Partial<Expense>) => boolean {
  const updateExpense = useExpenseStore(st => st.updateExpense);
  const { t } = useTranslation();

  // `cambios`: una edición que entra en la misma escritura (T-334). Si el store
  // la rechaza, el gasto tampoco se restaura.
  return useCallback((expenseId: string, cambios?: Partial<Expense>) => {
    const gasto = useExpenseStore.getState().expenses.find(e => e.id === expenseId);
    if (!gasto || !currentUser || rechazaCambios(gasto.groupId, currentUser.id, t)) return false;
    const restaurado = updateExpense(expenseId, {
      ...cambios,
      isDeleted: false,
      // T-186: etiqueta LWW sin firma para que Actividad muestre quién
      // restauró, sin depender de ningún voto (el modo «con acuerdo» se sacó).
      restoredById: currentUser.id,
    });
    if (restaurado && gasto.isDeleted) {
      useCommentStore.getState().restoreForExpense(expenseId, gasto.updatedAt);
    }
    return restaurado;
  }, [currentUser, updateExpense, t]);
}

/** Restaurar desde Actividad, avisando si cambia el saldo de quien ya salió (T-388). */
export function useRestaurarConAviso(currentUser: User | null): (expenseId: string) => void {
  const restaurar = useRestoreExpense(currentUser);
  const avisarSaldo = useAvisoDeSaldoSinCobrar();
  return useCallback((expenseId: string) => {
    const escribir = () => { restaurar(expenseId); };
    if (!avisarSaldo(expenseId, { isDeleted: false }, escribir)) escribir();
  }, [restaurar, avisarSaldo]);
}

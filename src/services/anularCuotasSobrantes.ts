import { cuotasSobrantes } from '@/src/algorithms/recurrentes';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { schedulePublish } from '@/src/store/publicarGrupo';

/** Borra (con lápida) las cuotas de recurrentes frenadas que llegaron tarde (T-312). */
export function anularCuotasSobrantes(): void {
  const lapidas = cuotasSobrantes(
    useExpenseStore.getState().expenses, useRecurringStore.getState().recurring);
  if (lapidas.length === 0) return;
  useExpenseStore.getState().mergeExpenses(lapidas);
  for (const groupId of new Set(lapidas.map(e => e.groupId))) schedulePublish(groupId);
}

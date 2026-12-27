import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { olvidarOfertas } from '@/src/sync/invitaciones/groupKeyOffers';

/**
 * Borra la copia de un grupo de este teléfono, sin más. Aparte de
 * `salirDelGrupo` porque el motor de sync también la usa (T-360) y no puede
 * importar lo que congela los movimientos en Personal.
 */
export function borrarCopiaDeGrupo(groupId: string): void {
  /**
   * Los comentarios no tienen `groupId`: cuelgan del gasto. Así que los ids de
   * los gastos de este grupo se calculan **antes** de purgarlos — después ya no
   * hay contra qué resolverlos.
   */
  const gastosDelGrupo = new Set(
    useExpenseStore.getState().expenses.filter(e => e.groupId === groupId).map(e => e.id),
  );

  reemplazar(useExpenseStore, 'expenses', s => s.expenses.filter(e => e.groupId !== groupId),
    (st, v) => st.mergeExpenses(v));
  reemplazar(usePaymentStore, 'payments', s => s.payments.filter(p => p.groupId !== groupId),
    (st, v) => st.mergePayments(v));
  reemplazar(useRecurringStore, 'recurring', s => s.recurring.filter(r => r.groupId !== groupId),
    (st, v) => st.mergeRecurring(v));
  reemplazar(useCommentStore, 'comments', s => s.comments.filter(c => !gastosDelGrupo.has(c.expenseId)),
    (st, v) => st.mergeComments(v));
  reemplazar(useGroupStore, 'groups', s => s.groups.filter(g => g.id !== groupId),
    (st, v) => st.mergeGroups(v));

  // La clave del grupo: sin ella este teléfono ya no puede abrir sus sobres.
  // El cursor del topic lo olvidó `marcarConTopic` antes de llegar acá.
  useGroupKeyStore.getState().forgetKey(groupId);

  // Y las ofertas de clave de ese grupo (T-136): sin la copia local no queda
  // nada que elegir, y una oferta vieja adoptada haría «elegible» una clave
  // que el grupo ya no tiene. `olvidarOfertas` también limpia el conflicto
  // forzado del grupo.
  olvidarOfertas(groupId);
}

/**
 * Vaciar y volver a mergear a los sobrevivientes.
 *
 * Es exactamente la técnica de `applyBackup` (`src/services/backup.ts`) y por el
 * mismo motivo: el merge sobre una lista vacía agrega todo, así que el resultado
 * es la lista que se le pasa — y **se persiste**, porque persistir es lo que
 * hacen los `mergeX`. No hace falta agregarle un método nuevo a cada store.
 */
function reemplazar<S, K extends string>(
  store: { getState: () => S; setState: (p: Record<K, never[]>) => void },
  campo: K,
  sobrevivientes: (s: S) => unknown[],
  volverAMeter: (s: S, v: never[]) => void,
): void {
  const quedan = sobrevivientes(store.getState()) as never[];
  store.setState({ [campo]: [] } as Record<K, never[]>);
  volverAMeter(store.getState(), quedan);
}

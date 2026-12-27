import { tieneHeredera } from '@/src/algorithms/cuotasHeredadas';
import { materializeRecurring } from '@/src/services/materializeRecurring';
import { recrearRecurrentes, traspasosPropios } from '@/src/services/recurrentesDelTraspaso';
import { useAuthStore } from '@/src/store/authStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { mismaPersona } from '@/src/store/identityAlias';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { useRecurringStore } from '@/src/store/recurringStore';
import { applyDueRecurring } from '@/src/store/session';
import type { Group, RecurringExpense } from '@/src/types/models';

/**
 * T-396: recurrentes que quien traspasó no llegó a leer (o que se crearon
 * después en el viejo). No se mudan solos: cualquiera con la clave del grupo
 * viejo puede escribir una plantilla, así que la persona la ve y decide.
 */
export function recurrentesRezagados(
  nuevo: Group,
  // La pantalla los pasa: así la cuenta memorizada se rehace cuando cambian.
  todas: readonly RecurringExpense[] = useRecurringStore.getState().recurring,
  yo: string | undefined = useAuthStore.getState().currentUser?.id,
): RecurringExpense[] {
  const estaEnElNuevo = (id: string) => nuevo.memberIds.some(m => mismaPersona(m, id));
  if (!yo || nuevo.isDeleted || nuevo.supersededByGroupId || !estaEnElNuevo(yo)) return [];

  // La cadena de traspasos míos que termina en este grupo.
  const cadena = [nuevo.id];
  const mios = traspasosPropios();
  for (let i = 0; i < cadena.length; i++) {
    for (const t of mios) if (t.nuevo === cadena[i] && !cadena.includes(t.viejo)) cadena.push(t.viejo);
  }

  return todas.filter(r => !r.isDeleted
    && r.groupId !== nuevo.id && cadena.includes(r.groupId)
    && r.currency === nuevo.currency && estaEnElNuevo(r.createdById)
    && typeof r.rule?.startDate === 'number'
    && !cadena.some(id => id !== r.groupId && tieneHeredera(r.id, id, todas)));
}

/**
 * La pasa al grupo nuevo como un alta mía. Lo vencido hasta el traspaso queda
 * en el viejo (entra como saldo pendiente) y lo posterior se genera en el nuevo,
 * igual que si se hubiera traspasado a tiempo. `false` = ya no había qué pasar.
 */
export function pasarRecurrente(id: string, nuevoId: string): boolean {
  const yo = useAuthStore.getState().currentUser?.id;
  const { groups } = useGroupStore.getState();
  const nuevo = groups.find(g => g.id === nuevoId);
  const vieja = nuevo && recurrentesRezagados(nuevo).find(r => r.id === id);
  const viejo = vieja && groups.find(g => g.id === vieja.groupId);
  if (!yo || !nuevo || !vieja || !viejo) return false;

  const { expenses } = materializeRecurring([vieja], nuevo.createdAt, { [viejo.id]: viejo.memberIds });
  useExpenseStore.getState().mergeExpenses(expenses);
  recrearRecurrentes(viejo.id, nuevo.id, yo, [], {
    solo: [id], desde: t => Math.max(nuevo.createdAt, t.rule.startDate),
  });
  schedulePublish(viejo.id);
  applyDueRecurring();
  return true;
}

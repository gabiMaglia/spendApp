import { origenRecurrenteDe } from '@/src/algorithms/derivedRecurring';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Expense, Group } from '@/src/types/models';

/**
 * Id de la plantilla que un traspaso crea en el grupo nuevo. Lleva el de la
 * vieja para reconocer, sin campos nuevos, que las dos generan la misma cuota,
 * y con su prefijo conserva la regla de reparto de T-322 (`netaEnElGasto`).
 */
export function idHeredado(templateId: string, nuevoId: string): string {
  return `${templateId.split('~')[0]}~${nuevoId}`;
}

/**
 * T-345: cuota del grupo viejo que vence después del traspaso y cuya plantilla
 * pasó al nuevo. La creó quien todavía no se había enterado: la que vale es la
 * del grupo nuevo. La 1.0.9 conservaba el id de la plantilla, así que sus
 * traspasos no entran acá y no pierden nada.
 */
export function cuotaHeredada(e: Expense, groups: readonly Group[]): boolean {
  const origen = origenRecurrenteDe(e.id);
  if (!origen) return false;
  const nuevoId = groups.find(g => g.id === e.groupId)?.supersededByGroupId;
  const nuevo = nuevoId ? groups.find(g => g.id === nuevoId) : undefined;
  if (!nuevo || origen.vencimiento <= nuevo.createdAt) return false;
  const heredera = idHeredado(origen.templateId, nuevo.id);
  return useRecurringStore.getState().recurring.some(r => r.id === heredera);
}

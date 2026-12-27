import { origenRecurrenteDe } from '@/src/algorithms/derivedRecurring';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Expense, Group, RecurringExpense } from '@/src/types/models';

/** El origen, sin lo que le agregaron los traspasos anteriores. */
const base = (templateId: string) => templateId.split('~')[0];

/**
 * Id de la plantilla que un traspaso crea en el grupo nuevo. Lleva el de la
 * vieja para reconocerla sin campos nuevos, y con su prefijo conserva la regla
 * de reparto de T-322 (`netaEnElGasto`). La parte al azar impide que alguien
 * ocupe ese id de antemano.
 */
export function idHeredado(templateId: string, uuid: string): string {
  return `${base(templateId)}~${uuid}`;
}

/** Sólo cuenta la que está EN el grupo nuevo: por el viejo no se puede escribir ahí. */
export function tieneHeredera(
  templateId: string, nuevoId: string, recurrentes: readonly RecurringExpense[],
): boolean {
  const prefijo = `${base(templateId)}~`;
  // Con el mismo id no es heredera: es la mudanza de la 1.0.9.
  return recurrentes.some(r => r.groupId === nuevoId && r.id !== templateId && r.id.startsWith(prefijo));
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
  return tieneHeredera(origen.templateId, nuevo.id, useRecurringStore.getState().recurring);
}

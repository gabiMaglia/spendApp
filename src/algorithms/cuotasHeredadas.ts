import { origenRecurrenteDe } from '@/src/algorithms/derivedRecurring';
import { sucesoresVistos } from '@/src/store/archiveStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Expense, Group, PersonalEntry, RecurringExpense } from '@/src/types/models';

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

type Indice = Map<string, string[]>;

/** Por lista de plantillas: se arma una vez y sirve para todas las cuotas (T-366). */
const indices = new WeakMap<readonly RecurringExpense[], Indice>();

const clave = (groupId: string, templateId: string) => `${groupId}\n${base(templateId)}`;

/** Las herederas posibles (`<origen>~…`) por grupo y origen. */
function indiceDe(recurrentes: readonly RecurringExpense[]): Indice {
  let indice = indices.get(recurrentes);
  if (indice) return indice;
  indice = new Map();
  for (const r of recurrentes) {
    if (!r.id.includes('~')) continue;
    const k = clave(r.groupId, r.id);
    const ids = indice.get(k);
    if (ids) ids.push(r.id);
    else indice.set(k, [r.id]);
  }
  indices.set(recurrentes, indice);
  return indice;
}

/** Sólo cuenta la que está EN el grupo nuevo: por el viejo no se puede escribir ahí. */
export function tieneHeredera(
  templateId: string, nuevoId: string, recurrentes: readonly RecurringExpense[],
): boolean {
  // Con el mismo id no es heredera: es la mudanza de la 1.0.9.
  return !!indiceDe(recurrentes).get(clave(nuevoId, templateId))?.some(id => id !== templateId);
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

/**
 * T-370: ya salí del grupo nuevo (se fueron él y la heredera) y recién llega la
 * cuota del viejo. La prueba de que es la misma es lo que quedó congelado en
 * Personal: la cuota de un grupo sucesor, del mismo origen y vencimiento. Sin
 * eso no se tapa nada.
 */
export function yaContadaPorHeredera(
  guardados: readonly PersonalEntry[], groups: readonly Group[],
): (e: Expense) => boolean {
  const contadas = new Map<string, string[]>();
  const claveDe = (groupId: string, templateId: string, vencimiento: number) =>
    `${clave(groupId, templateId)}\n${vencimiento}`;
  for (const g of guardados) {
    if (g.isDeleted || g.kind !== 'group_replicated' || !g.sourceGroupId) continue;
    const origen = origenRecurrenteDe(g.sourceGroupExpenseId ?? '');
    if (!origen?.templateId.includes('~')) continue;
    const k = claveDe(g.sourceGroupId, origen.templateId, origen.vencimiento);
    contadas.set(k, [...(contadas.get(k) ?? []), origen.templateId]);
  }

  const vistosAntes = contadas.size > 0 ? sucesoresVistos() : new Map<string, string>();
  return e => {
    const origen = contadas.size > 0 ? origenRecurrenteDe(e.id) : null;
    if (!origen) return false;
    const vistos = new Set<string>();
    let id: string | undefined = e.groupId;
    // Los sucesores, también los que ya no están: los nombra la marca del
    // anterior y, si ese también se fue, lo que quedó anotado al verlos.
    while (id && !vistos.has(id)) {
      vistos.add(id);
      id = groups.find(g => g.id === id)?.supersededByGroupId ?? vistosAntes.get(id);
      if (id && contadas.get(claveDe(id, origen.templateId, origen.vencimiento))
        ?.some(t => t !== origen.templateId)) return true;
    }
    return false;
  };
}

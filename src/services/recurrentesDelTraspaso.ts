import { v4 as uuidv4 } from 'uuid';

import { idHeredado, tieneHeredera } from '@/src/algorithms/cuotasHeredadas';
import { origenRecurrenteDe, type OrigenRecurrente } from '@/src/algorithms/derivedRecurring';
import { dueSlots } from '@/src/algorithms/recurrence';
import { materializeRecurring } from '@/src/services/materializeRecurring';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { mismaPersona } from '@/src/store/identityAlias';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { flushScopedWrites, readScoped, writeScoped } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { syncedNow } from '@/src/utils/syncedClock';
import type { Group, RecurringExpense } from '@/src/types/models';

/** T-331: qué pasa con las plantillas recurrentes cuando se traspasa un grupo. */

/** Cuánto puede ir adelantado el reloj que creó una cuota para que se le crea. */
export const MARGEN_DE_CUOTA_MS = 48 * 60 * 60 * 1000;

const storage = createSecureStorage('groups');
const DIARIO = 'traspaso_en_curso_v1';
type Diario = { viejo: string; nuevo: string; plantillas: string[] };
const PROPIOS = 'traspasos_propios_v1';
const VISTOS = 'rezagados_vistos_v1';
type TraspasoPropio = { viejo: string; nuevo: string };

/**
 * Los traspasos que hizo ESTE teléfono (T-396). La marca del grupo viaja sin
 * firma, así que no sirve para saber de qué grupo anterior avisar.
 */
function traspasosPropios(): TraspasoPropio[] {
  try {
    const lista: unknown = JSON.parse(readScoped(storage, PROPIOS) ?? '[]');
    return Array.isArray(lista) ? lista as TraspasoPropio[] : [];
  } catch { return []; }
}

const vivasDe = (groupId: string): RecurringExpense[] =>
  useRecurringStore.getState().recurring.filter(r => r.groupId === groupId && !r.isDeleted);

/**
 * Los recurrentes vivos que quedaron en los grupos anteriores de `nuevo` y que
 * «Recurrentes» me muestra (T-396). Sólo se cuentan: la clave del grupo viejo no
 * rota, así que cualquiera que la tenga puede escribir ahí una plantilla.
 */
export function rezagadosDe(
  nuevo: Group, grupos: readonly Group[],
  plantillas: readonly RecurringExpense[], yo: string | undefined,
): string[] {
  if (!yo || nuevo.supersededByGroupId) return [];
  const cadena = [nuevo.id];
  const mios = traspasosPropios();
  for (let i = 0; i < cadena.length; i++) {
    for (const t of mios) if (t.nuevo === cadena[i] && !cadena.includes(t.viejo)) cadena.push(t.viejo);
  }
  const anteriores = new Set(grupos
    .filter(g => g.id !== nuevo.id && cadena.includes(g.id) && !g.isDeleted
      && g.memberIds.some(m => mismaPersona(m, yo)))
    .map(g => g.id));
  return plantillas
    .filter(r => !r.isDeleted && anteriores.has(r.groupId) && typeof r.rule?.startDate === 'number'
      && !cadena.some(id => id !== r.groupId && tieneHeredera(r.id, id, plantillas)))
    .map(r => r.id);
}

/** Por grupo nuevo, los rezagados sobre los que ya se tocó «Entendido». */
function vistos(): Record<string, string[]> {
  try {
    const guardado: unknown = JSON.parse(readScoped(storage, VISTOS) ?? '{}');
    return guardado && typeof guardado === 'object' ? guardado as Record<string, string[]> : {};
  } catch { return {}; }
}

export const rezagadosVistos = (grupoId: string): string[] => vistos()[grupoId] ?? [];

export function marcarRezagadosVistos(grupoId: string, ids: string[]): void {
  const lista = [...new Set([...rezagadosVistos(grupoId), ...ids])];
  writeScoped(storage, VISTOS, JSON.stringify({ ...vistos(), [grupoId]: lista }));
}

/**
 * Se escribe en el acto, antes de tocar nada: los datos se vuelcan de a un
 * almacén y un corte en el medio puede dejar las plantillas sin grupo (T-352).
 */
export function anotarTraspaso(viejo: string, nuevo: string): void {
  const diario: Diario = { viejo, nuevo, plantillas: vivasDe(viejo).map(r => r.id) };
  writeScoped(storage, DIARIO, JSON.stringify(diario));
  writeScoped(storage, PROPIOS, JSON.stringify([...traspasosPropios(), { viejo, nuevo }]));
}

/** Las que el traspaso va a cargar antes de cortar y todavía no están. */
export function cuotasEnEspera(grupo: Group, ahora: number): number {
  const ya = new Set(useExpenseStore.getState().expenses.map(e => e.id));
  return materializeRecurring(vivasDe(grupo.id), ahora, { [grupo.id]: grupo.memberIds })
    .expenses.filter(e => !ya.has(e.id)).length;
}

/**
 * Las cuotas del grupo viejo que ya cuentan como generadas. Sólo las que la
 * regla de su plantilla da de verdad y hasta `hasta`: el id lo escribe
 * cualquiera con la clave del grupo, y una fecha inventada correría el alta del
 * grupo nuevo (T-345).
 */
export function cuotasGeneradas(viejoId: string, hasta: number): OrigenRecurrente[] {
  const reglas = new Map(vivasDe(viejoId).map(r => [r.id, r.rule]));
  return useExpenseStore.getState().expenses.flatMap(e => {
    if (e.groupId !== viejoId || e.isDeleted) return [];
    const origen = origenRecurrenteDe(e.id);
    const regla = origen && reglas.get(origen.templateId);
    if (!origen || !regla || origen.vencimiento > hasta) return [];
    return dueSlots(regla, origen.vencimiento - 1, origen.vencimiento).length > 0 ? [origen] : [];
  });
}

/**
 * Conserva calendario, reparto, pagador, pausa y hasta dónde generó. El id es
 * nuevo: mover la plantilla no llegaba a los demás teléfonos.
 */
export function recrearRecurrentes(
  viejoId: string, nuevoId: string, createdById: string, generadas: OrigenRecurrente[],
  solo?: string[],
): void {
  const { addRecurring, removeRecurring } = useRecurringStore.getState();
  const ahora = syncedNow();
  // Se mira lo que había en el nuevo ANTES: dos del viejo con el mismo origen
  // pasan las dos, así una falsa no le quita el lugar a la de verdad (T-366).
  const previas = useRecurringStore.getState().recurring;
  for (const vieja of vivasDe(viejoId)) {
    if (solo && !solo.includes(vieja.id)) continue;
    if (!tieneHeredera(vieja.id, nuevoId, previas)) {
      const { k: _k, s: _s, rev: _rev, ...datos } = vieja;
      // Una cuota que otro creó con el reloj adelantado ya se trasladó: no se repite.
      const yaGeneradas = generadas.filter(c => c.templateId === vieja.id).map(c => c.vencimiento);
      const lastMaterializedAt = yaGeneradas.length > 0
        ? Math.max(vieja.lastMaterializedAt ?? 0, ...yaGeneradas)
        : vieja.lastMaterializedAt;
      addRecurring({
        ...datos, id: idHeredado(vieja.id, uuidv4()), groupId: nuevoId, lastMaterializedAt,
        createdById, createdAt: ahora, updatedAt: ahora,
      });
    }
    removeRecurring(vieja.id);
  }
  // El alta y la baja van al disco ya, junto con el resto del traspaso.
  flushScopedWrites();
  schedulePublish(nuevoId, undefined, { silenciosa: true });
  writeScoped(storage, DIARIO, '');
}

/**
 * Al arrancar: si el traspaso murió a mitad de guardar. Con el grupo nuevo en
 * disco, se terminan de pasar las plantillas; sin él, vuelven al viejo.
 */
export function completarTraspasoCortado(): void {
  const crudo = readScoped(storage, DIARIO);
  if (!crudo) return;
  const { viejo, nuevo, plantillas } = JSON.parse(crudo) as Diario;
  const grupoNuevo = useGroupStore.getState().groups.find(g => g.id === nuevo);

  if (grupoNuevo) {
    // Sólo las que había al traspasar: una que llegó después se queda en el viejo.
    const generadas = cuotasGeneradas(viejo, grupoNuevo.createdAt);
    recrearRecurrentes(viejo, nuevo, grupoNuevo.createdById, generadas, plantillas);
  } else {
    const { recurring, updateRecurring, removeRecurring } = useRecurringStore.getState();
    for (const r of recurring) {
      if (plantillas.includes(r.id) && r.isDeleted) updateRecurring(r.id, { isDeleted: false });
      else if (r.groupId === nuevo && !r.isDeleted) removeRecurring(r.id);
    }
    flushScopedWrites();
    writeScoped(storage, DIARIO, '');
  }
  schedulePublish(viejo);
}

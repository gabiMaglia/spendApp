import { v4 as uuidv4 } from 'uuid';
import type { Group } from '@/src/types/models';
import { buildCarryOverExpenses, saldosCierran } from '@/src/algorithms/groupCarryOver';
import { saldosVisibles } from '@/src/algorithms/deudasDelGrupo';
import { cierreParaTraspaso } from '@/src/services/grupoCerrado';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { anotarSucesorVisto, useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { announceGroupToContacts } from '@/src/sync/motor/relayEngine';
import { syncedNow } from '@/src/utils/syncedClock';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { truncar, MAX_TEXTO_CORTO } from '@/src/sync/nucleo/topes';
import { applyDueRecurring } from '@/src/store/session';
import { recordError } from './errorLog';
import {
  MARGEN_DE_CUOTA_MS, anotarTraspaso, cuotasGeneradas, recrearRecurrentes,
} from './recurrentesDelTraspaso';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { conAlta, rosterDe } from '@/src/algorithms/roster';

/**
 * Siguiente nombre disponible para un traspaso repetido (Important #5a,
 * revisión final). `traspasarGrupo` nombraba siempre `"${nombre} (2)"`, así
 * que traspasar un grupo YA traspasado una vez (p.ej. "Viaje (2)") chocaba
 * con el nombre existente en vez de avanzar a "(3)".
 *
 * Se despoja un sufijo `" (N)"` final del nombre base ANTES de buscar, para
 * no componer sufijos ("Viaje (2) (2)"), y se busca el N más chico (≥ 2) que
 * no choque con ningún nombre ya existente.
 *
 * T-150 ronda 2 (D3, verifier): el resultado se trunca a `MAX_TEXTO_CORTO`.
 * El predicado de recibir/publicar ya no descarta por caracteres (T-150,
 * enmienda), pero un nombre de grupo sigue siendo un texto que la app misma
 * genera — sin este truncado, traspasos repetidos con un nombre base ya
 * cerca del tope podían crecer sin límite con cada sufijo " (N)".
 *
 * T-150 ronda 2/5 — defecto 2 del handoff (regresión de la ronda anterior):
 * truncar el string YA ARMADO (`base + sufijo`) cortaba el sufijo, no la
 * base — con una base de 200 el sufijo entero desaparecía (el nombre nuevo
 * quedaba igual al viejo) y con una base un poco más corta el corte caía a
 * mitad del sufijo ("... (2" sin cerrar), que el regex de la línea 33 ya no
 * reconoce, así que el siguiente traspaso repetía el mismo nombre. Ahora se
 * trunca la BASE, reservando el lugar exacto que ocupa el sufijo elegido —
 * el sufijo nunca se corta, y la búsqueda de colisión corre sobre el
 * candidato YA truncado (que es el que de verdad se va a guardar).
 */
export function siguienteNombreDisponible(nombreBase: string, nombresExistentes: string[]): string {
  const base = nombreBase.replace(/ \(\d+\)$/, '');
  const existentes = new Set(nombresExistentes);
  let n = 2;
  let candidato = candidatoTruncado(base, n);
  while (existentes.has(candidato)) {
    n += 1;
    candidato = candidatoTruncado(base, n);
  }
  return candidato;
}

/** `base` truncada para que `base + " (n)"` quepa entero en `MAX_TEXTO_CORTO`. */
function candidatoTruncado(base: string, n: number): string {
  const sufijo = ` (${n})`;
  const baseAcotada = truncar(base, MAX_TEXTO_CORTO - sufijo.length);
  return `${baseAcotada}${sufijo}`;
}

/**
 * Traspasa un grupo a uno nuevo (T-058, PO 2026-09-20): no copia los gastos
 * viejos — cierra el balance del grupo viejo en uno o más `Expense` de
 * traspaso (uno por moneda, `buildCarryOverExpenses`) dentro del grupo
 * nuevo, y archiva el viejo de forma irrevocable (`reason: 'limit'`).
 *
 * `description` ya viene resuelta (con `t()`) desde la UI — este servicio no
 * depende de i18n, sigue el mismo criterio de pureza que el resto de
 * `src/algorithms`. Se trunca a `MAX_TEXTO_CORTO` acá (T-150 ronda 2, D3):
 * es interpolada con el nombre del grupo viejo (`carryover_description`,
 * `app/groups/[id].tsx`), así que un nombre largo la hacía crecer sin tope.
 */
export function traspasarGrupo(grupoViejo: Group, description: string, createdById: string): Group {
  if (cierreParaTraspaso(grupoViejo.id, createdById)) throw new Error('traspaso de un grupo cerrado');
  const descripcionAcotada = truncar(description, MAX_TEXTO_CORTO);
  // Lo ya vencido entra en el saldo que se traslada; la plantilla nueva sigue
  // desde ahí. Mismo reloj que el alta del grupo nuevo: esa fecha separa las
  // cuotas de un grupo de las del otro (T-345).
  const ahora = syncedNow();
  try {
    // Con el grupo lleno es la única vez que sus cuotas frenadas se generan.
    applyDueRecurring(ahora, grupoViejo.id);
  } catch (e) {
    recordError({ message: `applyDueRecurring al traspasar: ${(e as Error)?.message ?? 'error'}`, fatal: false });
  }
  const { expenses } = useExpenseStore.getState();
  const { payments } = usePaymentStore.getState();
  // Con el saldo pendiente de un traspaso anterior, si lo hubiera.
  const libro = libroDeDeudas(grupoViejo, { groups: useGroupStore.getState().groups, expenses, payments });
  const balances = saldosVisibles(libro.expenses, libro.payments, grupoViejo.memberIds);

  // Antes de escribir nada: el traspaso no queda a medias.
  if (!saldosCierran(balances)) {
    recordError({ message: 'traspaso cancelado: los saldos no cierran', fatal: false });
    throw new Error('traspaso con saldos que no cierran');
  }

  const generadas = cuotasGeneradas(grupoViejo.id, ahora + MARGEN_DE_CUOTA_MS);
  const nombresExistentes = useGroupStore.getState().groups
    .filter(g => !g.isDeleted)
    .map(g => g.name);
  // El roster del grupo nuevo son ALTAS NUEVAS a `ahora`, no una copia del
  // historial de `miembros` del viejo (T-182): a quien traspasa no le
  // interesa arrastrar bajas viejas, sólo quién está vivo HOY en el grupo
  // que se cierra. `memberIds` (derivado) sale de ahí, nunca de una copia
  // directa del array del viejo.
  const miembrosNuevo = grupoViejo.memberIds.reduce(
    (m, uid) => conAlta({ miembros: m } as Group, uid, ahora).miembros,
    {} as Group['miembros'],
  );
  // `memberIds` va en el mismo literal (no en dos pasos): un `as Group` con
  // `memberIds` ausente y `miembros` presente falla el chequeo de tipos
  // ("neither type sufficiently overlaps").
  const grupoNuevo: Group = {
    id: uuidv4(),
    name: siguienteNombreDisponible(grupoViejo.name, nombresExistentes),
    miembros: miembrosNuevo,
    memberIds: rosterDe(miembrosNuevo),
    currency: grupoViejo.currency,
    // Nunca antes que una cuota ya trasladada: el reloj que la creó puede ir adelantado.
    createdAt: Math.max(ahora, ...generadas.map(c => c.vencimiento)),
    updatedAt: ahora,
    isDeleted: false,
    createdById,
    defaultSplitMode: grupoViejo.defaultSplitMode,
  };

  const carryOvers = buildCarryOverExpenses(balances, grupoNuevo.id, descripcionAcotada, createdById);

  anotarTraspaso(grupoViejo.id, grupoNuevo.id);
  // Sin timbre: al grupo nuevo todavía no está suscripto nadie más. Suena una
  // sola vez, con la publicación del viejo.
  useGroupStore.getState().addGroup(grupoNuevo, { silenciosa: true });
  for (const gasto of carryOvers) {
    useExpenseStore.getState().addExpense(gasto);
  }

  // Sin esto el grupo nuevo es invisible para todos menos quien traspasó: sin
  // clave no entra en `syncableGroupIds()` (no sincroniza) y sin anuncio nadie
  // más recibe esa clave ni se entera de que el grupo existe.
  useGroupKeyStore.getState().ensureKey(grupoNuevo.id);
  void announceGroupToContacts(grupoNuevo.id, { notificar: false });

  useGroupStore.getState().updateGroup(grupoViejo.id, { supersededByGroupId: grupoNuevo.id });
  // `updateGroup` no publica: sin esto los demás no se enteran del traspaso y
  // cuentan la deuda en los dos grupos (T-311). Se marca antes de volcar, así un
  // corte no deja el viejo sin publicar; la publicación espera, y arma el estado
  // ya con las bajas de las plantillas.
  schedulePublish(grupoViejo.id);
  // El viejo queda archivado y ahí ya no se materializa: cada recurrente vivo
  // pasa a ser una plantilla NUEVA y mía en el grupo nuevo, y la vieja se
  // cancela. Los demás reciben las dos cosas como cualquier registro (T-331).
  // Termina volcando a disco: el archivado se escribe en el acto, y un corte
  // ahí no puede dejar el viejo archivado sin grupo nuevo.
  recrearRecurrentes(grupoViejo.id, grupoNuevo.id, createdById, generadas);

  useArchiveStore.getState().setArchived(grupoViejo.id, true, 'limit');
  anotarSucesorVisto(grupoViejo.id, grupoNuevo.id);

  return grupoNuevo;
}

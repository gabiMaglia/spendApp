import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { activeUserId } from '@/src/store/userScope';
import { esYo } from '@/src/store/identityAlias';
import { syncedNow } from '@/src/utils/syncedClock';
import { cuotasAnuladasAlSalir, derivadosDelGrupo } from '@/src/algorithms/movimientosDerivados';
import { marcarConTopic } from '@/src/sync/motor/pendingDrain';
import {
  marcarSalidaPendiente, limpiarSalidaPendiente, salidasPendientes,
  estaPublicacionPendiente, limpiarPublicacionPendiente,
} from '@/src/sync/motor/publicacionPendiente';
import { removePendingJoinsDeGrupo } from '@/src/store/identityStore';
import { olvidarOfertas } from '@/src/sync/invitaciones/groupKeyOffers';
import { anotarGrupoDejado } from '@/src/sync/contactos/buzonesViejos';

/**
 * **Salir de un grupo, en el orden que importa** (T-089 · §5).
 *
 * Son tres cosas y **el orden entre ellas no es preferencia**:
 *
 *  1. **sacarse del roster y que eso SALGA** — si no, el grupo nunca se entera;
 *  2. **marcar el grupo como pendiente de drenaje** — desde acá este teléfono no
 *     vuelve a publicar hasta haber leído el buzón, porque conserva la clave y
 *     puede reingresar (no hay rotación de época);
 *  3. **purgar la copia local** — lo único que puede hacer cierto el «arranca
 *     desde 0» del PO.
 *
 * ⚠️ **Corrección sobre la spec, encontrada al implementar.** El §3.2 proponía
 * marcar adentro de `groupStore.leaveGroup`, «después del `schedulePublish`».
 * **No alcanza**: ese `schedulePublish` es un `setTimeout`, así que cuando por
 * fin dispara la marca ya está puesta y **bloquea la publicación de salida** —
 * el grupo se quedaría sin enterarse de que la persona se fue. Por eso la marca
 * se pone acá, **después de que la publicación terminó de verdad**, y no adentro
 * del store.
 *
 * **Por qué la purga no contradice la regla #1** («nunca DELETE físico, siempre
 * tombstone»): esa regla gobierna **lo que se sincroniza**. Un tombstone es un
 * registro que viaja para que el otro también borre. Acá el borrado es local y
 * unilateral: nadie más se entera y nada viaja. Hacerlo con tombstones les
 * borraría los gastos a los que se quedaron, que es exactamente el daño que
 * T-074 §1 se niega a hacer.
 *
 * Y lo que la investigación de Splitwise confirmó (P-16, 2026-09-08): **el grupo
 * no olvida nada**. Los gastos de quien se fue siguen ahí para los demás, y si
 * vuelve los ve de nuevo. Lo único que se limpia es su propia copia.
 */
export async function salirDelGrupo(groupId: string, userId: string): Promise<void> {
  // 1 · el roster, y que la publicación salga de verdad antes de trabar nada.
  useGroupStore.getState().leaveGroup(groupId, userId);
  // T-252: la salida queda anotada de forma persistente. Si no sale ahora (sin
  // red), la copia local NO se purga —antes se purgaba igual y la salida, junto
  // con todo lo no publicado, se perdía para siempre— y el motor reintenta y
  // completa la salida cuando la publicación por fin sale.
  marcarSalidaPendiente(groupId);
  // T-356: acá y no en la purga, que puede tardar: un link nuevo tocado en el medio queda.
  removePendingJoinsDeGrupo(groupId);

  let salio = false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { publishNow } = require('@/src/sync/motor/relayEngine') as typeof import('@/src/sync/motor/relayEngine');
    const r = await publishNow(groupId);
    // `undefined` (dobles de test) cuenta como salida; el real siempre devuelve resultado.
    salio = !r || r.ok;
  } catch { /* queda pendiente: lo completa `completarSalidasPendientes` */ }

  if (salio) await completarSalida(groupId);
}

/**
 * Pasos 2 y 3 de la salida, ya con la publicación fuera: marcar y purgar.
 * El usuario ve el grupo como «ya salí» desde el principio (el roster local ya
 * lo dio de baja); lo único que se posterga es borrar la copia.
 */
async function completarSalida(groupId: string): Promise<void> {
  limpiarSalidaPendiente(groupId);

  // 2 · desde acá, este grupo no publica hasta drenar.
  await marcarConTopic([groupId]);

  // 3 · la copia local.
  purgarGrupoLocalmente(groupId);
  anotarGrupoDejado(groupId);
  limpiarPublicacionPendiente(groupId);
}

/**
 * T-252: completa las salidas cuya publicación salió después (reintento). Sin
 * red: una salida se completa cuando el grupo ya no tiene publicación pendiente,
 * o sea cuando el último estado —con la baja incluida— llegó al buzón.
 */
export async function completarSalidasPendientes(): Promise<void> {
  for (const groupId of salidasPendientes()) {
    const grupo = useGroupStore.getState().groups.find(g => g.id === groupId);
    // Sin copia que purgar, o reingresó al grupo mientras la salida esperaba:
    // purgar borraría la copia y la clave de un grupo del que vuelve a ser miembro.
    if (!grupo || grupo.memberIds.some(esYo)) {
      limpiarSalidaPendiente(groupId);
      continue;
    }
    if (estaPublicacionPendiente(groupId)) continue;
    await completarSalida(groupId);
  }
}

/**
 * Borra del dispositivo todo lo de un grupo. **Local y unilateral: nada viaja.**
 *
 * Los `User` de los demás **NO se tocan**: pueden estar en otros grupos, y
 * borrarlos dejaría esos grupos mostrando ids en vez de nombres.
 *
 * La técnica —vaciar y volver a mergear a los sobrevivientes— es la misma que ya
 * usa `applyBackup` (`src/services/backup.ts`), y por el mismo motivo: no hace
 * falta agregarle un método nuevo a cada store.
 */
export function purgarGrupoLocalmente(groupId: string): void {
  /**
   * T-229: Personal deriva de los gastos y pagos que hay en el teléfono. Antes
   * de borrarlos, lo que puse, pagué y cobré en este grupo se congela en
   * `personalStore` con los mismos ids: salir del grupo no borra lo que gasté.
   */
  const me = activeUserId();
  if (me) {
    const congelados = derivadosDelGrupo({
      expenses: useExpenseStore.getState().expenses,
      payments: usePaymentStore.getState().payments,
      groups: useGroupStore.getState().groups,
      me, groupId,
    });
    if (congelados.length > 0) usePersonalStore.getState().mergeEntries(congelados);
  }

  const anuladas = cuotasAnuladasAlSalir({
    expenses: useExpenseStore.getState().expenses, groups: useGroupStore.getState().groups,
    groupId, now: syncedNow(),
  });
  if (anuladas.length > 0) usePersonalStore.getState().mergeEntries(anuladas);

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

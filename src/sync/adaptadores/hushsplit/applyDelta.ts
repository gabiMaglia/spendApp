import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { ponerNombreAMisPerfilesViejos } from '@/src/store/misPerfilesViejos';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { observeRecords, precalentarVeredicto, enLoteDeSalud, type LocalCore } from '@/src/sync/confianza/recordHealth';
import type { CoreKind, CoreRecord } from '@/src/sync/confianza/recordCore';
import { mismaPersona } from '@/src/store/identityAlias';
import { ejecutarGanchoTrasAplicar } from '@/src/sync/motor/ganchoPostSync';

/**
 * Versión de FEATURES del delta, aparte de `version` (que es el formato).
 *
 * `version` no se puede tocar: `applyDelta` descarta el delta entero si no es 1,
 * así que subirla haría que un peer viejo ignore TODO en silencio — peor que el
 * problema que queremos resolver. Este campo es opcional y sólo sirve para
 * DETECTAR con quién estamos hablando: si llega un delta sin él, el otro
 * dispositivo tiene una versión anterior a los gastos con varios pagadores, y
 * va a mostrar balances distintos a los nuestros (acredita el total al pagador
 * principal porque ignora el desglose). No se puede arreglar de este lado, pero
 * sí avisarle al usuario en vez de dejarlo descubrir números que no cuadran.
 */
export const DELTA_FEATURE_VERSION = 2;

/**
 * T-206-A (D1): hasta acá `SyncDelta` también tenía `groupKeys?` y
 * `personal?`. Los dos existían SÓLO para el pairing QR (`buildDelta`, este
 * mismo archivo) — un canal autenticado por presencia física, distinto del
 * relay, donde SÍ era correcto adoptar claves de grupo directo del sobre.
 * Ese canal (`useSyncQR.ts` y su pantalla, `app/sync/index.tsx`) se fue
 * entero con T-083/T-192/T-193: no queda ninguna pantalla que llegue a
 * armar un delta con esos campos. `acotarDeltaAlGrupo.ts` ya los vaciaba
 * siempre para lo que entra por el relay (S3-A1, `drainGroupAcotado.test.ts`)
 * — la única vía real que queda —, así que sacarlos del tipo no cambia nada
 * que corriera: sólo borra la posibilidad de que alguien la reabra.
 */
export interface SyncDelta {
  version: 1;
  /** Ausente ⇒ el peer es anterior a DELTA_FEATURE_VERSION. */
  featureVersion?: number;
  fromUserId: string;
  timestamp: number;
  groups: ReturnType<typeof useGroupStore.getState>['groups'];
  expenses: ReturnType<typeof useExpenseStore.getState>['expenses'];
  payments: ReturnType<typeof usePaymentStore.getState>['payments'];
  users: ReturnType<typeof useUserStore.getState>['users'];
  /** Plantillas recurrentes. Opcional: los deltas de versiones previas no la traen. */
  recurring?: ReturnType<typeof useRecurringStore.getState>['recurring'];
  /** Comentarios. Opcional por la misma razón. */
  comments?: ReturnType<typeof useCommentStore.getState>['comments'];
}

/**
 * Qué `rev` tenemos ya de cada id, para el descarte barato de la medición.
 *
 * `rev` ausente cuenta como 0 —es todo lo anterior a T-041— y por eso el mapa
 * guarda el número y no el registro: hay que poder distinguir "no lo tenemos"
 * de "lo tenemos sin `rev`", que son cosas distintas y se veían iguales.
 */
function revLocal<T extends { id: string; rev?: number }>(
  lista: readonly T[],
): (id: string) => LocalCore {
  const previos = new Map<string, number>();
  for (const r of lista) previos.set(r.id, r.rev ?? 0);
  return id => {
    const rev = previos.get(id);
    return rev === undefined ? undefined : { rev };
  };
}

/**
 * **El gate de T-041 · S6: se verifica, se cuenta, y no cambia nada** (R1).
 *
 * Va acá y no en `drainGroup` porque las tres puertas de entrada —el relay, el
 * QR y el pairing P2P— desembocan en `applyDelta`: en el transporte quedarían
 * dos bypass.
 *
 * Corre **antes** de los merges a propósito: el descarte por `rev` compara
 * contra lo que este device tiene ahora, y después de mergear ya sería tarde.
 *
 * Y va envuelta en un `try`: la medición no puede tener poder de veto ni por
 * accidente. Si observar explota, el merge corre igual — un registro que no se
 * pudo medir se muestra y suma como cualquier otro.
 */
function observeDelta(delta: SyncDelta): void {
  try {
    enLoteDeSalud(() => {
      observeRecords('group', delta.groups, revLocal(useGroupStore.getState().groups));
      observeRecords('expense', delta.expenses, revLocal(useExpenseStore.getState().expenses));
      observeRecords('payment', delta.payments, revLocal(usePaymentStore.getState().payments));
      observeRecords('comment', delta.comments ?? [], revLocal(useCommentStore.getState().comments));
      observeRecords('recurring', delta.recurring ?? [],
        revLocal(useRecurringStore.getState().recurring));
    });
  } catch {
    // `users` no entra: no tiene núcleo económico firmable.
  }
}

/**
 * Las verificaciones que `observeDelta` va a necesitar, una por paso: quien
 * llama decide cada cuánto cede el hilo (`prepararAplicacion.ts`). Cada paso
 * devuelve si pagó curva.
 */
export function pasosDeVerificacion(delta: SyncDelta): (() => boolean)[] {
  const pasos = <K extends CoreKind>(
    kind: K, records: readonly CoreRecord[K][], lista: readonly { id: string; rev?: number }[],
  ) => {
    if (records.length === 0) return [];
    const local = revLocal(lista);
    return records.map(r => () => precalentarVeredicto(kind, r, local((r as { id: string }).id)));
  };
  return [
    ...pasos('group', delta.groups, useGroupStore.getState().groups),
    ...pasos('expense', delta.expenses, useExpenseStore.getState().expenses),
    ...pasos('payment', delta.payments, usePaymentStore.getState().payments),
    ...pasos('comment', delta.comments ?? [], useCommentStore.getState().comments),
    ...pasos('recurring', delta.recurring ?? [], useRecurringStore.getState().recurring),
  ];
}

/**
 * Aplica un delta recibido del otro dispositivo.
 * Usa LWW (Last-Write-Wins) por updatedAt en cada store.
 * También vincula usuarios placeholder con la cuenta real del remitente.
 */
export function applyDelta(delta: SyncDelta, currentUserId: string): void {
  if (delta.version !== 1) return;

  observeDelta(delta);

  useGroupStore.getState().mergeGroups(delta.groups);
  useExpenseStore.getState().mergeExpenses(delta.expenses);
  usePaymentStore.getState().mergePayments(delta.payments);

  /**
   * Merge usuarios — filtra el propio perfil para no pisarlo, **incluidas mis
   * identidades viejas** (T-048). Un peer republica el estado completo del
   * grupo, así que el perfil que yo escribí con la cuenta anterior vuelve en
   * cada sobre: sin `mismaPersona`, entraba al store como si fuera otra
   * persona y me aparecía a mí mismo en la lista de contactos y en los saldos.
   *
   * Es `mismaPersona` y no `idCanonico` porque este módulo arma el delta que
   * VIAJA: acá sólo puede entrar un primitivo que devuelva un booleano.
   */
  const externalUsers = delta.users.filter(u => !mismaPersona(u.id, currentUserId));
  useUserStore.getState().mergeUsers(externalUsers);
  ponerNombreAMisPerfilesViejos({ delBuzon: delta.users });

  // Las plantillas recurrentes viajan como cualquier otro registro (LWW).
  // Los deltas viejos no las traen: se toleran con ?? [] en vez de romper.
  useRecurringStore.getState().mergeRecurring(delta.recurring ?? []);
  useCommentStore.getState().mergeComments(delta.comments ?? []);

  // Va al final: decide mirando grupos, gastos y pagos ya mergeados.
  ejecutarGanchoTrasAplicar(currentUserId);
}

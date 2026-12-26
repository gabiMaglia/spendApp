import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { pagosQueCuentan } from '@/src/algorithms/settlementStatus';
import { nacioConElGrupo, sucesorPresente } from '@/src/algorithms/traspaso';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { mismaPersona } from '@/src/store/identityAlias';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { readScoped, writeScoped } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { Group } from '@/src/types/models';

const storage = createSecureStorage('groups');
const KEY = 'traspasos_republicados_v1';

/** ¿El saldo del viejo ya está en el nuevo, o no había nada que trasladar? */
function saldoTrasladado(viejo: Group, sucesor: Group): boolean {
  const { expenses } = useExpenseStore.getState();
  // Los borrados cuentan: llegaron. Borrar el traspaso es decisión de alguien.
  if (expenses.some(e => nacioConElGrupo(e, sucesor))) return true;
  return calculateBalancesByCurrency(
    expenses.filter(e => e.groupId === viejo.id),
    pagosQueCuentan(usePaymentStore.getState().payments, viejo),
    viejo.memberIds,
  ).every(b => b.balances.every(x => x.amount === 0));
}

/**
 * **El archivado de un traspaso lo hace cada teléfono** (T-311): no viaja por
 * sync. Sólo cuando el grupo nuevo ya está acá; si todavía no llegó —o llegó
 * sin su gasto de traspaso y el viejo tiene saldo— archivar haría desaparecer
 * la deuda. Idempotente.
 */
export function archivarTraspasados(me: string): void {
  const { groups } = useGroupStore.getState();
  for (const viejo of groups) {
    if (useArchiveStore.getState().archiveReason(viejo.id) === 'limit') continue;
    const sucesor = sucesorPresente(viejo, groups, me);
    if (sucesor && saldoTrasladado(viejo, sucesor)) {
      useArchiveStore.getState().setArchived(viejo.id, true, 'limit');
    }
  }
}

/**
 * Hasta la 1.0.9 el traspaso no publicaba el grupo viejo, así que la marca
 * `supersededByGroupId` podía no haber salido nunca de este teléfono. Se
 * publica una vez por grupo, sin avisar a nadie.
 */
export function republicarMarcasDeTraspaso(me: string): void {
  let hechos: string[] = [];
  try { hechos = JSON.parse(readScoped(storage, KEY) ?? '[]') as string[]; } catch { /* se rehace */ }

  const faltan = useGroupStore.getState().groups.filter(g =>
    !!g.supersededByGroupId && !g.isDeleted && !hechos.includes(g.id)
    && g.memberIds.some(m => mismaPersona(m, me))
    && !!useGroupKeyStore.getState().getKey(g.id));
  if (faltan.length === 0) return;

  for (const g of faltan) schedulePublish(g.id, undefined, { silenciosa: true });
  writeScoped(storage, KEY, JSON.stringify([...hechos, ...faltan.map(g => g.id)]));
}

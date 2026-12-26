import { v4 as uuidv4 } from 'uuid';

import { deudaEntre, deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { esYo, miIdEnElGrupo } from '@/src/store/identityAlias';
import { usePaymentStore } from '@/src/store/paymentStore';
import type { Payment } from '@/src/types/models';

const tal = (id: string) => id;

/**
 * **Saldar cuando figuro dos veces en el grupo** (T-344).
 *
 * Con dos identidades mías en el roster, los demás (sin mis alias) las ven como
 * dos personas: un pago a nombre de la que no debe les deja la deuda viva y les
 * inventa una al revés. El pago se escribe a nombre de quien debe o cobra, uno
 * por identidad, según la deuda SIN alias. Del otro lado no se asume nada.
 *
 * Primero se cubre lo de la identidad que venía en el pago; lo que sobre de la
 * deuda se suma a la primera. La suma es siempre el monto original.
 */
export function partirPorIdentidad(pago: Payment): Payment[] {
  const { groups } = useGroupStore.getState();
  const group = groups.find(g => g.id === pago.groupId);
  const mias = group?.memberIds.filter(esYo) ?? [];
  const salgo = esYo(pago.fromUserId);
  if (!group || mias.length < 2 || salgo === esYo(pago.toUserId) || pago.targetCurrency) return [pago];

  const libro = libroDeDeudas(group, {
    groups, expenses: useExpenseStore.getState().expenses, payments: usePaymentStore.getState().payments,
  }, tal);
  const deudas = deudasDelGrupo(libro.expenses, libro.payments, group.memberIds, tal);
  const lado = salgo ? 'fromUserId' : 'toUserId';
  const propia = mias.includes(pago[lado]) ? pago[lado] : miIdEnElGrupo(group.memberIds);

  let resto = pago.amount;
  const partes: { id: string; amount: number }[] = [];
  for (const id of [propia, ...mias.filter(m => m !== propia).sort()]) {
    const par = { ...pago, [lado]: id };
    const amount = Math.min(resto, deudaEntre(deudas, par.fromUserId, par.toUserId, pago.currency, tal));
    if (amount <= 0) continue;
    partes.push({ id, amount });
    resto -= amount;
  }
  if (partes.length === 0) return [pago];
  partes[0]!.amount += resto;

  return partes.map((p, i) => ({ ...pago, id: i === 0 ? pago.id : uuidv4(), [lado]: p.id, amount: p.amount }));
}

/** La puerta de los pagos que se cargan desde una pantalla. */
export function registrarPago(pago: Payment): void {
  usePaymentStore.getState().addPayments(partirPorIdentidad(pago));
}

import type { Group, Expense, Payment } from '@/src/types/models';
import { rosterDe } from '@/src/algorithms/roster';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { tieneDeudaViva } from '@/src/algorithms/deudaViva';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { esYo } from '@/src/store/identityAlias';

/**
 * T-187 + T-228: al borrar la cuenta, de qué grupos sale sola — sólo de los
 * que no tiene ninguna deuda viva en ninguna dirección (la misma regla que
 * salir a mano). Donde la tiene, el grupo la sigue viendo como «Cuenta
 * borrada» con la deuda visible.
 */
export function gruposParaSalir(
  accountId: string,
  groups: readonly Group[],
  expenses: readonly Expense[],
  payments: readonly Payment[],
): string[] {
  return groups
    // En un grupo puedo figurar con un id viejo (invitado que después enlazó).
    .filter(g => !g.isDeleted && rosterDe(g.miembros).some(id => id === accountId || esYo(id)))
    .filter(g => {
      const libro = libroDeDeudas(g, { groups, expenses, payments });
      const deudas = deudasDelGrupo(libro.expenses, libro.payments, rosterDe(g.miembros));
      return !tieneDeudaViva(deudas, accountId);
    })
    .map(g => g.id);
}

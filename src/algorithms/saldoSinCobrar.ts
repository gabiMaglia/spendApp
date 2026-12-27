import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { deudasDelGrupo, netosDeDeudas } from '@/src/algorithms/deudasDelGrupo';
import { libroDeDeudas, type DatosDeDeuda, type Libro } from '@/src/algorithms/libroDeDeudas';
import { expensePayers } from '@/src/algorithms/payers';
import { idCanonico } from '@/src/store/identityAlias';
import type { Expense, Group } from '@/src/types/models';

/** Por persona y moneda: su neto menos lo que explican las deudas que ve. */
function sinExplicar({ expenses, payments }: Libro, miembros: string[]): Map<string, number> {
  const visibles = netosDeDeudas(deudasDelGrupo(expenses, payments, miembros));
  const resto = new Map<string, number>();
  for (const { userId, balances } of calculateBalancesByCurrency(expenses, payments, miembros)) {
    for (const b of balances) resto.set(`${userId}|${b.currency}`, b.amount);
  }
  for (const [currency, netos] of visibles) {
    for (const [userId, monto] of netos) {
      const clave = `${userId}|${currency}`;
      resto.set(clave, (resto.get(clave) ?? 0) - monto);
    }
  }
  return resto;
}

const gente = (e: Expense) => [...expensePayers(e), ...e.splits].map(x => idCanonico(x.userId));

/**
 * Si guardar `despues` le deja a algún miembro MÁS plata que ninguna deuda
 * muestra, devuelve a quienes ya no están en el gasto; si no, nada (T-388).
 * Achicar esa diferencia no avisa (T-400).
 */
export function dejaSinExplicar(group: Group, datos: DatosDeDeuda, despues: Expense): string[] {
  const libro = libroDeDeudas(group, datos);
  const antes = libro.expenses.find(e => e.id === despues.id);
  if (!antes) return [];
  // Se rearma el libro: el saldo pendiente de un grupo anterior depende de esto.
  const luego = libroDeDeudas(group, {
    ...datos, expenses: datos.expenses.map(e => (e.id === despues.id ? despues : e)),
  });

  const vigentes = new Set(group.memberIds.map(idCanonico));
  const de = sinExplicar(libro, group.memberIds);
  const a = sinExplicar(luego, group.memberIds);
  // Un reparto entre varios pagadores mueve centavos sueltos: eso no es plata.
  const redondeo = gente(antes).length + gente(despues).length;
  const crece = [...a].some(([clave, resto]) => vigentes.has(clave.slice(0, clave.lastIndexOf('|')))
    && Math.abs(resto) - Math.abs(de.get(clave) ?? 0) > redondeo);
  if (!crece) return [];

  return [...new Set([...gente(antes), ...gente(despues)])].filter(id => !vigentes.has(id));
}

import { expensePayers } from '@/src/algorithms/payers';
import { idCanonico } from '@/src/store/identityAlias';
import type { Expense } from '@/src/types/models';

/** Lo que cada uno puso menos su parte, por moneda, con el signo dado. */
function sumar(saldos: Map<string, number>, e: Expense | undefined, signo: 1 | -1): void {
  if (!e || e.isDeleted) return;
  const mover = (userId: string, monto: number) => {
    const clave = `${idCanonico(userId)}|${e.currency}`;
    saldos.set(clave, (saldos.get(clave) ?? 0) + signo * monto);
  };
  for (const p of expensePayers(e)) mover(p.userId, p.amount);
  for (const s of e.splits) mover(s.userId, -s.amount);
}

/**
 * Quienes ya no están en el grupo y cuyo saldo cambiaría al pasar de `antes` a
 * `despues`: esa diferencia no la cobra ni la paga nadie (T-388).
 */
export function ausentesAfectados(miembros: string[], antes?: Expense, despues?: Expense): string[] {
  const cambio = new Map<string, number>();
  sumar(cambio, despues, 1);
  sumar(cambio, antes, -1);
  const vigentes = new Set(miembros.map(idCanonico));
  const ids = [...cambio].filter(([, monto]) => monto !== 0).map(([clave]) => clave.split('|')[0]!);
  return [...new Set(ids)].filter(id => !vigentes.has(id));
}

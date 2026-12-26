import { normalizePayers } from '@/src/algorithms/payers';
import type { Expense, Payer } from '@/src/types/models';

export type EleccionDePagadores = { multiPayer: boolean; payerId: string; payers: Payer[] };

/** Cómo arranca el formulario: al editar, con quien puso cada peso (T-310). */
export function pagadoresIniciales(original: Expense | undefined, yo: string): EleccionDePagadores {
  if (!original) return { multiPayer: false, payerId: yo, payers: [] };
  const desglose = original.payers ?? [];
  return desglose.length > 1
    ? { multiPayer: true, payerId: original.paidById, payers: desglose }
    : { multiPayer: false, payerId: desglose[0]?.userId ?? original.paidById, payers: [] };
}

/**
 * Pagadores a guardar. Sin cambios se devuelve lo guardado tal cual: el
 * principal no se recalcula. `payers` va SIEMPRE (ver `normalizePayers`).
 */
export function camposDePagador(
  original: Expense | undefined, e: EleccionDePagadores, amount: number,
): { paidById: string; payers: Payer[] | undefined } {
  if (original) {
    const antes = pagadoresIniciales(original, '');
    const igual = antes.multiPayer === e.multiPayer && (e.multiPayer
      ? e.payers === antes.payers
      : e.payerId === antes.payerId && (!original.payers?.length || amount === original.amount));
    if (igual) return { paidById: original.paidById, payers: original.payers };
  }
  return e.multiPayer ? normalizePayers(e.payers) : { paidById: e.payerId, payers: undefined };
}

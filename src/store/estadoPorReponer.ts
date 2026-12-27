import { createSecureStorage } from '@/src/utils/secureStorage';
import type { DeleteJournal } from '@/src/store/deleteJournal';

/**
 * T-395: el estado final que un borrado cancelado o abandonado no llegó a
 * reponer. La purga pudo llevarse gastos que los demás no habían leído, así que
 * no se tira con el diario. Son los mismos sobres sellados que él guardaba.
 */
const storage = createSecureStorage('auth');
const KEY = 'acct::por_reponer';
/** Como el buzón: pasados 30 días se deja de intentar y no queda nada anotado. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type PorReponer = {
  accountId: string;
  topic: string;
  emisor: string;
  sobres: string[];
  /** Cuándo se pidió el borrado. */
  desde: number;
  /** Qué sale en vez de `sobres` (con «Cuenta borrada») si esa cuenta volvió. */
  siVuelve?: string[];
};

export function leerPorReponer(): PorReponer[] {
  try {
    const v: unknown = JSON.parse(storage.getString(KEY) ?? '[]');
    if (!Array.isArray(v)) return [];
    const vigentes = (v as PorReponer[]).filter(d => Array.isArray(d?.sobres) && Date.now() - d.desde < TTL_MS);
    if (vigentes.length < v.length) guardarLista(vigentes);
    return vigentes;
  } catch {
    return [];
  }
}

export const hayEstadoPorReponer = (): boolean => leerPorReponer().length > 0;

function guardarLista(lista: PorReponer[]): void {
  if (lista.length === 0) storage.delete(KEY);
  else storage.set(KEY, JSON.stringify(lista));
}

/** Reemplaza lo anotado para esa cuenta y ese topic; sin sobres, lo saca. */
export function anotarPorReponer(d: PorReponer): void {
  const otros = leerPorReponer().filter(o => o.accountId !== d.accountId || o.topic !== d.topic);
  guardarLista(d.sobres.length > 0 ? [...otros, d] : otros);
}

/** Antes de soltar un diario con envíos sin hacer. `volvio`: la cuenta entró de nuevo. */
export function conservarFinales(diario: DeleteJournal, volvio = false): void {
  for (const [topic, sobres] of Object.entries(diario.finales ?? {})) {
    // Sin `sinPerfil` (diario de 1.0.9) sale todo: mejor el aviso que perder gastos.
    const datos = diario.sinPerfil?.[topic];
    anotarPorReponer({
      accountId: diario.accountId,
      topic,
      emisor: diario.emisor ?? '',
      desde: diario.startedAt,
      sobres: volvio ? datos ?? sobres : sobres,
      siVuelve: volvio ? undefined : datos,
    });
  }
}

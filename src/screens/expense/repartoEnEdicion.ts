import { buildSplits } from '@/src/algorithms/buildSplits';
import { splitsPorPorcentajes } from '@/src/algorithms/recurringSplits';
import { formatPercent } from '@/src/constants/currencies';
import { mismaPersona } from '@/src/store/identityAlias';
import {
  estadoInicialPorcentajes, leerPorcentaje, roundPct, type EstadoPorcentajes,
} from '@/src/screens/expense/repartoDeGasto';
import type { Expense, SplitMode } from '@/src/types/models';

/**
 * Reparto al EDITAR (T-310). Regla: lo que el usuario no tocó, no cambia.
 * Los participantes son los del gasto, no los miembros actuales del grupo.
 */

export type Parte = { userId: string; amount: number };

/**
 * El reparto guardado llevado a `amount`, sin cambiar participantes ni modo.
 * Con el mismo monto son las mismas partes, centavo por centavo. Va en el orden
 * guardado para que no dependa de quién edita.
 */
export function repartirConservando(gasto: Expense, amount: number): Parte[] {
  const guardadas = gasto.splits.map(s => ({ userId: s.userId, amount: s.amount }));
  if (amount === gasto.amount) return guardadas;

  const ids = guardadas.map(s => s.userId);
  const pesos = guardadas.map(s => s.amount);
  const iguales = () => buildSplits(amount, ids, 'equal');
  const proporcionable = gasto.amount > 0 && pesos.every(p => Number.isInteger(p) && p >= 0) && pesos.some(p => p > 0);
  const nuevas = gasto.splitMode === 'equal' || !proporcionable
    ? iguales()
    : gasto.splitMode === 'percentage'
      // «Sus mismos %»: los que muestra la pantalla (dos decimales).
      ? splitsPorPorcentajes(amount, ids, pesos.map(p => roundPct((p / gasto.amount) * 100)))
      : buildSplits(amount, ids, 'shares', pesos);
  return nuevas.map(s => ({ userId: s.userId, amount: s.amount }));
}

/** Participantes del gasto y, al final, los miembros de hoy que no estaban. */
export function filasConNuevos(participantes: string[], miembros: string[]): string[] {
  return [...participantes, ...miembros.filter(m => !participantes.some(p => mismaPersona(p, m)))];
}

/**
 * Filas de porcentaje cuando la lista cambia con los campos ya puestos: quien
 * recibe el «resto» sigue siendo el mismo, y los que entran van antes de él.
 * `conocidos`: las filas que había cuando se llenaron.
 */
export function conRestoEstable(filas: string[], conocidos: string[]): string[] {
  const previos = conocidos.filter(id => filas.includes(id));
  const resto = previos.pop();
  if (resto === undefined) return filas;
  return [...previos, ...filas.filter(id => !conocidos.includes(id)), resto];
}

/**
 * Campos de porcentaje para lo que el gasto ya reparte, en el orden de `filas`;
 * quien no participaba arranca en 0 %.
 */
export function porcentajesDeEdicion(gasto: Expense, filas: string[]): EstadoPorcentajes {
  const base = estadoInicialPorcentajes({ ...gasto, splitMode: 'percentage' }, filas);
  const nuevos = filas.filter(id => !gasto.splits.some(s => s.userId === id)).length;
  if (nuevos === 0 || base.splitMode !== 'percentage') return base;

  // Con nuevos al final, el último participante absorbe el redondeo: si no,
  // el «resto» les daría 0,01 % a los que no participan.
  const tipeados = [...base.customPercents];
  const ultimo = filas.length - nuevos - 1;
  const otros = tipeados.slice(0, ultimo).reduce((a, p) => a + leerPorcentaje(p), 0);
  tipeados[ultimo] = formatPercent(roundPct(100 - otros));
  // «Todos igual» les daría parte a los nuevos.
  return { ...base, percentSub: 'custom', customPercents: tipeados };
}

export function estadoInicialDeReparto(gasto: Expense, filas: string[]): Omit<EstadoPorcentajes, 'splitMode'> & { splitMode: SplitMode } {
  if (gasto.splitMode === 'percentage') return porcentajesDeEdicion(gasto, filas);
  return { splitMode: gasto.splitMode, percentSub: 'same', samePercent: '', customPercents: [] };
}

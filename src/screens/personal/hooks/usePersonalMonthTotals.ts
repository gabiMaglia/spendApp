import { useMemo } from 'react';
import { movimientosDelMes } from '@/src/screens/personal/utils/movimientosDelMes';
import { useMovimientosPersonales } from '@/src/screens/personal/hooks/useMovimientosPersonales';
import { repartirDelMes, type BucketPersonal } from '@/src/algorithms/personalMonth';
import { useFx } from '@/src/store/useFx';
import { sumConverted } from '@/src/services/fxTotals';
import type { PersonalEntry } from '@/src/types/models';

/** Movimientos del mes activo, ordenados, y sus totales por balde (ingreso/gasto/grupo/carryover). */
export function usePersonalMonthTotals(activeMonth: string) {
  // T-229: guardados + derivados de gastos y pagos.
  const entries = useMovimientosPersonales();
  const { fx, display: cur, loading: fxLoading } = useFx();

  const monthEntries = useMemo(() => movimientosDelMes(entries, activeMonth), [entries, activeMonth]);

  // Memoizado (PO 2026-09-22, rendimiento en gama baja): antes se ordenaba
  // en el JSX, en CADA render de la pantalla (cambiar de tema, abrir el
  // BudgetSheet, etc.), aunque `monthEntries` no hubiera cambiado un pelo.
  const entriesOrdenadas = useMemo(
    () => [...monthEntries].sort((a, b) => b.date - a.date),
    [monthEntries],
  );

  const sumar = (pred: (e: PersonalEntry) => boolean) =>
    sumConverted(
      monthEntries.filter(pred).map(e => ({ currency: e.currency, minor: e.amount })),
      cur, fx,
    );

  const baldes   = repartirDelMes(monthEntries);
  const porBalde = (b: BucketPersonal) => sumar(e => baldes[b].includes(e));
  const income   = porBalde('income');
  const expense  = porBalde('expense');
  const group    = porBalde('group');
  const carryPos = porBalde('carryPos');
  const carryNeg = porBalde('carryNeg');

  const totalIncome       = income.totalMinor;
  const totalExpense      = expense.totalMinor;
  const totalGroup        = group.totalMinor;
  const positiveCarryover = carryPos.totalMinor;
  const negativeCarryover = carryNeg.totalMinor;
  const totalSpent        = totalExpense + totalGroup + negativeCarryover;

  const pendientes = [...expense.unconverted, ...group.unconverted, ...carryNeg.unconverted];
  const pendientesAFavor = [...income.unconverted, ...carryPos.unconverted];

  // T-109 / T-351: una cifra con un balde sin cotizar, y el pedido en vuelo,
  // muestra `--`. Cada una mira sólo los baldes que la componen.
  const pendiente = {
    ingreso: fxLoading && income.pending,
    personal: fxLoading && expense.pending,
    grupos: fxLoading && group.pending,
    gastado: fxLoading && (expense.pending || group.pending || carryNeg.pending),
    aFavor: fxLoading && (income.pending || carryPos.pending),
  };

  return {
    cur, monthEntries, entriesOrdenadas,
    totalIncome, totalExpense, totalGroup, totalSpent,
    positiveCarryover, negativeCarryover,
    pendientes, pendientesAFavor, pendiente,
    cargandoCotizaciones: fxLoading,
  };
}

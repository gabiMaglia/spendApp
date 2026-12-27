import { usePersonalStore } from '@/src/store/personalStore';
import { useFx } from '@/src/store/useFx';
import { convertMinor } from '@/src/services/fx';

/**
 * Presupuesto efectivo del mes y "disponible tras saldar" (T-137), en la moneda
 * de pantalla. El presupuesto tiene la suya (T-313): acá sólo se convierte, y
 * sin cotización queda `budgetUnavailable` — nunca cuenta como 0.
 *
 * Lo que me deben y lo que debo son valores de HOY: sólo entran en el mes
 * actual. `disponibleTrasSaldar` parte de `remaining` sin el agregado del
 * toggle y suma las dos deudas una vez cada una; `null` = no corresponde.
 */
export function useBudgetSummary({
  totalIncome, positiveCarryover, totalSpent, owedToMe, youOwe, esMesActual, pendiente,
}: {
  totalIncome: number;
  positiveCarryover: number;
  totalSpent: number;
  owedToMe: number;
  youOwe: number;
  esMesActual: boolean;
  /** Cuáles de esas cifras todavía esperan una cotización. */
  pendiente: { gastado: boolean; aFavor: boolean; meDeben: boolean; deudas: boolean };
}) {
  const budget = usePersonalStore(s => s.budget);
  const { fx, display, loading } = useFx();

  const hasBudget = budget.monthlyAmount > 0;
  const convertido = hasBudget ? convertMinor(budget.monthlyAmount, budget.currency, display, fx) : 0;
  const budgetUnavailable = convertido === null;
  const budgetPending = budgetUnavailable && loading;

  const owedInBudget    = esMesActual && budget.includeOwedToMe ? owedToMe : 0;
  const effectiveBudget = (convertido ?? 0) + totalIncome + positiveCarryover + owedInBudget;
  const remaining       = effectiveBudget - totalSpent;
  const pct = !budgetUnavailable && effectiveBudget > 0 ? Math.min(totalSpent / effectiveBudget, 1) : 0;

  const disponibleTrasSaldar = esMesActual && !budgetUnavailable && youOwe > 0
    ? remaining - owedInBudget + owedToMe - youOwe
    : null;

  const disponiblePendiente = pendiente.gastado || pendiente.aFavor || budgetPending
    || (esMesActual && budget.includeOwedToMe && pendiente.meDeben);

  return {
    disponiblePendiente,
    trasSaldarPendiente: disponiblePendiente || pendiente.deudas,
    budget, effectiveBudget, remaining, pct, hasBudget, owedInBudget,
    budgetUnavailable, budgetPending, disponibleTrasSaldar,
  };
}

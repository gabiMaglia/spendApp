import { mergeByIdLevels } from './mergeLevels';
import { conciliarPlantillas } from '@/src/algorithms/recurrentes';
import type { RecurringExpense } from '@/src/types/models';

/**
 * Merge de plantillas: por niveles más la conciliación de T-312. La usan el
 * sync (`recurringStore`) y el enlace de cuentas (`accountLink`). Lo que llega
 * sin forma de registro se descarta: un dato roto no puede cortar el delta.
 */
export function fusionarRecurrentes(
  current: RecurringExpense[], incoming: unknown, now: number,
): { recurring: RecurringExpense[]; republicar: string[] } {
  const validas = (Array.isArray(incoming) ? incoming : [])
    .filter((r): r is RecurringExpense => !!r && typeof r === 'object' && typeof r.id === 'string');
  return conciliarPlantillas(
    current, validas, mergeByIdLevels('recurring', current, validas, now), now);
}

export function mergeRecurringPure(
  current: RecurringExpense[], incoming: RecurringExpense[], now: number,
): RecurringExpense[] {
  return fusionarRecurrentes(current, incoming, now).recurring;
}

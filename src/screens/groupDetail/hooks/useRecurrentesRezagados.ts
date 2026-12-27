import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { rechazaCambios } from '@/src/services/grupoCerrado';
import { pasarRecurrente, recurrentesRezagados } from '@/src/services/recurrentesRezagados';
import { useAuthStore } from '@/src/store/authStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Group, RecurringExpense } from '@/src/types/models';

export function useRecurrentesRezagados(group: Group): {
  rezagados: RecurringExpense[];
  pasar: (id: string) => void;
} {
  const { t } = useTranslation();
  const recurring = useRecurringStore(s => s.recurring);
  const yo = useAuthStore(s => s.currentUser?.id);
  const rezagados = recurrentesRezagados(group, recurring, yo);
  const pasar = useCallback((id: string) => {
    if (!rechazaCambios(group.id, yo, t)) pasarRecurrente(id, group.id);
  }, [group.id, yo, t]);
  return { rezagados, pasar };
}

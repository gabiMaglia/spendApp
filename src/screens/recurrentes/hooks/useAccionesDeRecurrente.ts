import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';

import { rechazaCambios } from '@/src/services/grupoCerrado';
import { cancelarRecurrente, pausarRecurrente, reanudarRecurrente } from '@/src/services/recurrentes';
import { hapticDestructivo } from '@/src/utils/haptics';
import { useAuthStore } from '@/src/store/authStore';
import type { RecurringExpense } from '@/src/types/models';

export function useAccionesDeRecurrente() {
  const { t } = useTranslation();
  const yo = useAuthStore(s => s.currentUser?.id);

  const alternar = useCallback((plantilla: RecurringExpense) => {
    if (rechazaCambios(plantilla.groupId, yo, t)) return;
    const ok = plantilla.isActive ? pausarRecurrente(plantilla.id) : reanudarRecurrente(plantilla.id);
    if (!ok) Alert.alert(t('recurrentes.error_title'), t('recurrentes.error_body'));
  }, [t, yo]);

  const cancelar = useCallback((plantilla: RecurringExpense) => {
    hapticDestructivo();
    Alert.alert(
      t('recurrentes.cancel_title', { desc: plantilla.description }),
      t(plantilla.groupId === '' ? 'recurrentes.cancel_body_personal' : 'recurrentes.cancel_body_group'),
      [
        { text: t('common.go_back'), style: 'cancel' },
        { text: t('recurrentes.stop'), style: 'destructive', onPress: () => { if (!rechazaCambios(plantilla.groupId, yo, t)) cancelarRecurrente(plantilla.id); } },
      ],
    );
  }, [t, yo]);

  return { alternar, cancelar };
}

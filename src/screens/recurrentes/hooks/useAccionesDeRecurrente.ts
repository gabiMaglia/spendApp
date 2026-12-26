import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';

import { cancelarRecurrente, pausarRecurrente, reanudarRecurrente } from '@/src/services/recurrentes';
import { hapticDestructivo } from '@/src/utils/haptics';
import type { RecurringExpense } from '@/src/types/models';

export function useAccionesDeRecurrente() {
  const { t } = useTranslation();

  const alternar = useCallback((plantilla: RecurringExpense) => {
    const ok = plantilla.isActive ? pausarRecurrente(plantilla.id) : reanudarRecurrente(plantilla.id);
    if (!ok) Alert.alert(t('recurrentes.error_title'), t('recurrentes.error_body'));
  }, [t]);

  const cancelar = useCallback((plantilla: RecurringExpense) => {
    hapticDestructivo();
    Alert.alert(
      t('recurrentes.cancel_title', { desc: plantilla.description }),
      t(plantilla.groupId === '' ? 'recurrentes.cancel_body_personal' : 'recurrentes.cancel_body_group'),
      [
        { text: t('common.go_back'), style: 'cancel' },
        { text: t('recurrentes.stop'), style: 'destructive', onPress: () => cancelarRecurrente(plantilla.id) },
      ],
    );
  }, [t]);

  return { alternar, cancelar };
}

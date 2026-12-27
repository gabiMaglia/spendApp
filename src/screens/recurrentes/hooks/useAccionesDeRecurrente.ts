import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';

import { rechazaCambios } from '@/src/services/grupoCerrado';
import { cancelarRecurrente, pausarRecurrente, reanudarRecurrente } from '@/src/services/recurrentes';
import { hapticDestructivo } from '@/src/utils/haptics';
import { useAuthStore } from '@/src/store/authStore';
import { cargariaVencidas } from '@/src/store/session';
import type { RecurringExpense } from '@/src/types/models';

export function useAccionesDeRecurrente() {
  const { t } = useTranslation();
  const yo = useAuthStore(s => s.currentUser?.id);

  const alternar = useCallback((plantilla: RecurringExpense) => {
    // Reanudar agrega gastos; pausar y cancelar los cortan, y el archivado es
    // local: tienen que poder salir aunque acá el grupo esté cerrado (T-362).
    if (!plantilla.isActive && rechazaCambios(plantilla.groupId, yo, t)) return;
    const ok = plantilla.isActive ? pausarRecurrente(plantilla.id) : reanudarRecurrente(plantilla.id);
    if (!ok) Alert.alert(t('recurrentes.error_title'), t('recurrentes.error_body'));
  }, [t, yo]);

  const cancelar = useCallback((plantilla: RecurringExpense) => {
    hapticDestructivo();
    // Sólo se anuncian las vencidas si de verdad se van a cargar.
    const vencidas = cargariaVencidas(plantilla);
    const cuerpo = plantilla.groupId === ''
      ? t(vencidas ? 'recurrentes.cancel_body_personal' : 'recurrentes.cancel_body_personal_al_dia')
      : t(vencidas ? 'recurrentes.cancel_body_group' : 'recurrentes.cancel_body_group_al_dia');
    Alert.alert(
      t('recurrentes.cancel_title', { desc: plantilla.description }),
      cuerpo,
      [
        { text: t('common.go_back'), style: 'cancel' },
        { text: t('recurrentes.stop'), style: 'destructive', onPress: () => cancelarRecurrente(plantilla.id) },
      ],
    );
  }, [t]);

  return { alternar, cancelar };
}

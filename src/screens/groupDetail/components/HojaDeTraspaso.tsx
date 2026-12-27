import React from 'react';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Typography } from '@/src/constants/typography';
import { BottomSheet } from '@/src/components/Sheet';
import { cuotasEnEspera } from '@/src/services/recurrentesDelTraspaso';
import { estaBloqueado } from '@/src/algorithms/groupExpenseLimit';
import { syncedNow } from '@/src/utils/syncedClock';
import { useColors } from '@/src/skins/useSkin';
import { ActionButton } from '@/src/components/ActionButton';
import { useTraspasarGrupo } from '@/src/screens/groupDetail/hooks/useTraspasarGrupo';
import type { Group, User } from '@/src/types/models';

/**
 * Confirmación del traspaso (T-058): crea el grupo nuevo con los saldos
 * arrastrados y navega a él. T-223: salió de `app/groups/[id].tsx`.
 */
export function HojaDeTraspaso({
  visible, onClose, group, currentUser, cantidadGastos,
}: {
  visible: boolean;
  onClose: () => void;
  group: Group;
  currentUser: User | null;
  cantidadGastos: number;
}) {
  const { t } = useTranslation();
  const c = useColors();

  const { confirmar, leyendo } = useTraspasarGrupo({ visible, onClose, group, currentUser });

  // Sólo un grupo lleno las tiene frenadas: los demás ya las cargaron al abrir.
  const enEspera = visible && estaBloqueado(cantidadGastos) ? cuotasEnEspera(group, syncedNow()) : 0;

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <Text style={[Typography.h3, { color: c.text, marginBottom: 8 }]}>
        {t('groups.traspaso_confirm_title')}
      </Text>
      <Text style={[Typography.bodyM, { color: c.textSecondary, marginBottom: 20 }]}>
        {t('groups.traspaso_confirm_body', { count: cantidadGastos })}
      </Text>
      {enEspera > 0 && (
        <Text style={[Typography.bodyM, { color: c.textSecondary, marginBottom: 20 }]}>
          {t('groups.traspaso_cuotas_en_espera', { count: enEspera })}
        </Text>
      )}
      <ActionButton
        testID="traspaso-confirmar-btn"
        label={t('groups.traspaso_confirm_action')}
        action={confirmar}
        loading={leyendo}
        size="lg"
        full
      />
    </BottomSheet>
  );
}

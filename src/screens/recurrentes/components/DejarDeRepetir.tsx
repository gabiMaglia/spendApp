import React from 'react';
import { Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { Band, BandRow } from '@/src/components/Band';
import { useColors } from '@/src/skins/useSkin';
import { origenRecurrenteDe } from '@/src/algorithms/derivedRecurring';
import { useAccionesDeRecurrente } from '@/src/screens/recurrentes/hooks/useAccionesDeRecurrente';
import { useRecurrentes } from '@/src/screens/recurrentes/hooks/useRecurrentes';

/** Fila en una cuota (gasto o entrada personal) para frenar su plantilla. */
export function DejarDeRepetir({ recordId }: { recordId: string }) {
  const c = useColors();
  const { t } = useTranslation();
  const items = useRecurrentes();
  const { cancelar } = useAccionesDeRecurrente();
  // `de_<id>` es el primer gasto, el cargado a mano (ver `useGuardarGasto`).
  const templateId = origenRecurrenteDe(recordId)?.templateId ?? `de_${recordId}`;
  const item = items.find(i => i.plantilla.id === templateId);
  if (!item) return null;

  return (
    <Band style={{ marginTop: Spacing[6] }}>
      <BandRow onPress={() => cancelar(item.plantilla)} last accessibilityRole="button">
        <Ionicons name="repeat-outline" size={19} color={c.textSecondary} />
        <Text style={[Typography.bodyL, { flex: 1, color: c.text, fontWeight: '600' }]}>
          {t('recurrentes.stop')}
        </Text>
      </BandRow>
    </Band>
  );
}

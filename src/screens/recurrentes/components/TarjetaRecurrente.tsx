import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { ActionButton } from '@/src/components/ActionButton';
import { Band, BandRow } from '@/src/components/Band';
import { CategoryIcon } from '@/src/components/CategoryIcon';
import { useColors } from '@/src/skins/useSkin';
import { proximaCuota } from '@/src/algorithms/recurrentes';
import { puedePausar } from '@/src/services/recurrentes';
import type { Recurrente } from '@/src/screens/recurrentes/hooks/useRecurrentes';
import type { RecurringExpense } from '@/src/types/models';
import { useFormatos } from '@/src/hooks/useFormatos';

export function TarjetaRecurrente({
  item: { plantilla, grupo, archivado }, userId, onAlternar, onCancelar,
}: {
  item: Recurrente;
  userId: string;
  onAlternar: (p: RecurringExpense) => void;
  onCancelar: (p: RecurringExpense) => void;
}) {
  const { formatMoney, formatDate } = useFormatos();
  const c = useColors();
  const { t } = useTranslation();
  const proxima = proximaCuota(plantilla, Date.now());
  const estado = !plantilla.isActive ? t('recurrentes.paused')
    : archivado ? t('recurrentes.group_archived')
    : proxima === null ? t('recurrentes.ended')
    : t('recurrentes.next', {
        date: formatDate(proxima, { day: 'numeric', month: 'short', year: 'numeric' }),
      });
  const frecuencia = t(`recurrence.${plantilla.rule.frequency}`);

  return (
    <Band style={{ marginBottom: Spacing[3] }}>
      <BandRow>
        <CategoryIcon kind={plantilla.category} size={36} />
        <View style={styles.textos}>
          <Text style={[Typography.bodyL, { color: c.text }]} numberOfLines={1}>{plantilla.description}</Text>
          <Text style={[Typography.caption, { color: c.textTertiary }]} numberOfLines={1}>
            {grupo ? `${frecuencia} · ${grupo.name}` : frecuencia}
          </Text>
          <Text style={[Typography.caption, { color: plantilla.isActive ? c.textSecondary : c.brand.primary }]}>
            {estado}
          </Text>
        </View>
        <Text style={[Typography.amountS, { color: c.text }]}>
          {formatMoney(plantilla.amount, plantilla.currency)}
        </Text>
      </BandRow>
      <BandRow last style={styles.acciones}>
        {/* En uno ya traspasado nadie genera: pausar sólo firmaría lo que haya ahí (T-402). */}
        {!grupo?.supersededByGroupId && puedePausar(plantilla, userId) && (
          <ActionButton
            size="sm"
            variant="ghost"
            icon={plantilla.isActive ? 'pause-outline' : 'play-outline'}
            label={t(plantilla.isActive ? 'recurrentes.pause' : 'recurrentes.resume')}
            accessibilityLabel={`${t(plantilla.isActive ? 'recurrentes.pause' : 'recurrentes.resume')} ${plantilla.description}`}
            action={() => onAlternar(plantilla)}
          />
        )}
        <ActionButton
          size="sm"
          variant="danger"
          label={t('recurrentes.cancel')}
          accessibilityLabel={`${t('recurrentes.cancel')} ${plantilla.description}`}
          action={() => onCancelar(plantilla)}
        />
      </BandRow>
    </Band>
  );
}

const styles = StyleSheet.create({
  textos: { flex: 1, minWidth: 0, gap: 2 },
  acciones: { justifyContent: 'flex-end', gap: Spacing[3] },
});

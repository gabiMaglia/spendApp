import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { type CurrencyCode } from '@/src/constants/currencies';
import { useColors } from '@/src/skins/useSkin';
import type { MetricasDelMes } from '@/src/algorithms/metricasDelMes';
import { BloqueMetricas } from '@/src/screens/activity/metricas/BloqueMetricas';
import { useFormatos } from '@/src/hooks/useFormatos';

const ALTO = 72;

/** «Cómo viene el mes»: 4 barras (días 1–7, 8–14, 15–21, 22–fin). */
export function BloqueSemanas({
  semanas, moneda, semanaActual,
}: {
  semanas: MetricasDelMes['semanas'];
  moneda: CurrencyCode;
  /** Semana en curso (sólo en el mes actual); va destacada. */
  semanaActual: 0 | 1 | 2 | 3 | null;
}) {
  const { formatMoney } = useFormatos();
  const { t } = useTranslation();
  const c = useColors();
  const max = Math.max(...semanas);

  return (
    <BloqueMetricas titulo={t('activity.metrics.by_week')}>
      <View style={styles.fila}>
        {semanas.map((monto, i) => (
          <View
            key={i}
            testID={`metricas-semana-${i + 1}`}
            style={styles.columna}
            accessible
            accessibilityLabel={t('activity.metrics.a11y_week', { n: i + 1, monto: formatMoney(monto, moneda) })}
          >
            <View style={styles.pista} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <View
                style={{
                  height: max > 0 ? (monto / max) * ALTO : 0,
                  borderRadius: 6,
                  backgroundColor: i === semanaActual ? c.brand.primary : c.brand.primarySoft,
                }}
              />
            </View>
            <Text style={[Typography.caption, { color: c.textTertiary }]}>
              {t('activity.metrics.week_label', { n: i + 1 })}
            </Text>
          </View>
        ))}
      </View>
    </BloqueMetricas>
  );
}

const styles = StyleSheet.create({
  fila: { flexDirection: 'row', gap: Spacing[3] },
  columna: { flex: 1, alignItems: 'center', gap: Spacing[1] },
  pista: { height: ALTO, width: '100%', justifyContent: 'flex-end' },
});

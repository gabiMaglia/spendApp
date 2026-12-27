import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Typography } from '@/src/constants/typography';
import { type CurrencyCode } from '@/src/constants/currencies';
import { useColors } from '@/src/skins/useSkin';
import { BloqueMetricas } from '@/src/screens/activity/metricas/BloqueMetricas';
import { useFormatos } from '@/src/hooks/useFormatos';

/**
 * «Lo que te tocó»: mi parte de los gastos de grupo + mis gastos personales.
 * No es el «Gastado» de Personal (lo que salió de mi bolsillo). Sin mes
 * anterior (0) no hay comparación posible.
 */
export function BloqueLoQueTeToco({
  monto, mesAnterior, moneda, nombreMes, nombreMesActual = '',
}: {
  monto: number;
  mesAnterior: number;
  moneda: CurrencyCode;
  /** Mes contra el que se compara (el anterior). */
  nombreMes: string;
  nombreMesActual?: string;
}) {
  const { formatMoney } = useFormatos();
  const { t } = useTranslation();
  const c = useColors();
  const variacion = mesAnterior > 0 ? Math.round(((monto - mesAnterior) / mesAnterior) * 100) : 0;
  // «0% más» no dice nada: si redondea a 0 se calla la comparación.
  const hayComparacion = variacion !== 0;
  const sube = variacion > 0;
  const montoTxt = formatMoney(monto, moneda);

  const a11y = hayComparacion
    ? t('activity.metrics.a11y_share_delta', {
        mes: nombreMesActual, monto: montoTxt, pct: Math.abs(variacion), mesAnterior: nombreMes,
        dir: t(variacion < 0 ? 'activity.metrics.a11y_less' : 'activity.metrics.a11y_more'),
      })
    : t('activity.metrics.a11y_share', { mes: nombreMesActual, monto: montoTxt });

  return (
    <BloqueMetricas titulo={t('activity.metrics.your_share')} accessibilityLabel={a11y} testID="metricas-lo-que-te-toco">
      <Text style={[Typography.amountXL, { color: c.text }]}>{montoTxt}</Text>
      {hayComparacion && (
        <Text testID="metricas-delta" style={[Typography.bodyS, styles.delta, { color: c.textSecondary }]}>
          {sube ? '▲ ' : '▼ '}
          {t('activity.metrics.vs_previous', { pct: Math.abs(variacion), mes: nombreMes })}
        </Text>
      )}
    </BloqueMetricas>
  );
}

const styles = StyleSheet.create({ delta: { fontVariant: ['tabular-nums'] } });

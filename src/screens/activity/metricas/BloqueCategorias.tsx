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

/** «En qué se fue»: barra apilada por categoría + leyenda con el monto. */
export function BloqueCategorias({
  categorias, moneda,
}: {
  categorias: MetricasDelMes['categorias'];
  moneda: CurrencyCode;
}) {
  const { formatMoney } = useFormatos();
  const { t } = useTranslation();
  const c = useColors();
  const paleta = [c.brand.primary, c.brand.accent, c.semantic.positive, c.semantic.negative, c.textTertiary, c.border];
  const total = categorias.reduce((s, x) => s + x.monto, 0);
  const nombre = (cat: string) => (cat === 'otras' ? t('activity.metrics.others') : t(`categories.${cat}`));

  return (
    <BloqueMetricas titulo={t('activity.metrics.where_it_went')}>
      <View
        style={[styles.barra, { backgroundColor: c.border }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {categorias.map((x, i) => (
          <View key={x.categoria} style={{ width: `${total > 0 ? (x.monto / total) * 100 : 0}%`, backgroundColor: paleta[i % paleta.length] }} />
        ))}
      </View>
      {categorias.map((x, i) => {
        const monto = formatMoney(x.monto, moneda);
        return (
          <View
            key={x.categoria}
            testID={`metricas-cat-${x.categoria}`}
            style={styles.fila}
            accessible
            accessibilityLabel={t('activity.metrics.a11y_category', { categoria: nombre(x.categoria), monto })}
          >
            <View style={[styles.punto, { backgroundColor: paleta[i % paleta.length] }]} />
            <Text style={[Typography.bodyM, styles.nombre, { color: c.text }]}>{nombre(x.categoria)}</Text>
            <Text style={[Typography.amountS, { color: c.text }]}>{monto}</Text>
          </View>
        );
      })}
    </BloqueMetricas>
  );
}

const styles = StyleSheet.create({
  barra: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden' },
  fila: { flexDirection: 'row', alignItems: 'center', gap: Spacing[2] },
  punto: { width: 10, height: 10, borderRadius: 5 },
  nombre: { flex: 1 },
});

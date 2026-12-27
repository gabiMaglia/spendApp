import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { type CurrencyCode } from '@/src/constants/currencies';
import { useColors } from '@/src/skins/useSkin';
import { Segmented } from '@/src/components/Band';
import type { FilaQuienPone } from '@/src/algorithms/quienPone';
import { BloqueMetricas } from '@/src/screens/activity/metricas/BloqueMetricas';
import { useFormatos } from '@/src/hooks/useFormatos';

/** «Quién pone más»: dentro de UN grupo, barra = lo que pagó, marca = lo que le toca. */
export function BloqueQuienPone({
  filas, grupos, grupoId, onElegirGrupo, nombreDe, moneda,
}: {
  filas: FilaQuienPone[];
  grupos: { id: string; name: string }[];
  grupoId: string;
  onElegirGrupo: (id: string) => void;
  nombreDe: (userId: string) => string;
  moneda: CurrencyCode;
}) {
  const { formatMoney } = useFormatos();
  const { t } = useTranslation();
  const c = useColors();
  const tope = Math.max(0, ...filas.flatMap(f => [f.pago, f.leToca]));
  const pct = (n: number) => (tope > 0 ? (n / tope) * 100 : 0);

  return (
    <BloqueMetricas titulo={t('activity.metrics.who_pays')}>
      {grupos.length > 1 ? (
        <Segmented
          variant="tabs" scroll borde="ninguno"
          options={grupos.map(g => ({ key: g.id, label: g.name }))}
          value={grupoId} onChange={onElegirGrupo}
        />
      ) : (
        <Text style={[Typography.bodyL, { color: c.text }]}>{grupos[0]?.name}</Text>
      )}
      {filas.map(f => {
        const nombre = nombreDe(f.userId);
        return (
          <View
            key={f.userId}
            testID={`metricas-persona-${f.userId}`}
            style={styles.persona}
            accessible
            accessibilityLabel={t('activity.metrics.a11y_person', {
              nombre, pago: formatMoney(f.pago, moneda), leToca: formatMoney(f.leToca, moneda),
            })}
          >
            <View style={styles.encabezado}>
              <Text style={[Typography.bodyM, { color: c.text }]}>{nombre}</Text>
              <Text style={[Typography.amountS, { color: c.text }]}>{formatMoney(f.pago, moneda)}</Text>
            </View>
            <View
              style={[styles.pista, { backgroundColor: c.border }]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <View style={[styles.barra, { width: `${pct(f.pago)}%`, backgroundColor: c.brand.primary }]} />
              <View style={[styles.marca, { left: `${pct(f.leToca)}%`, backgroundColor: c.semantic.negative }]} />
            </View>
          </View>
        );
      })}
      <Text style={[Typography.caption, { color: c.textTertiary }]}>{t('activity.metrics.paid_vs_share')}</Text>
    </BloqueMetricas>
  );
}

const styles = StyleSheet.create({
  persona: { gap: Spacing[1] },
  encabezado: { flexDirection: 'row', justifyContent: 'space-between' },
  pista: { height: 10, borderRadius: 5 },
  barra: { height: 10, borderRadius: 5 },
  marca: { position: 'absolute', top: -3, width: 3, height: 16, borderRadius: 1.5, marginLeft: -1.5 },
});

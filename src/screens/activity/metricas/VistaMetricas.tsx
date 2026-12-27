import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { useColors } from '@/src/skins/useSkin';
import { Segmented } from '@/src/components/Band';
import { NavegadorDeMes } from '@/src/components/NavegadorDeMes';
import { mesAnteriorDe, semanaDe } from '@/src/algorithms/metricasDelMes';
import { useMetricas } from '@/src/screens/activity/hooks/useMetricas';
import { esYo } from '@/src/store/identityAlias';
import { BloqueLoQueTeToco } from '@/src/screens/activity/metricas/BloqueLoQueTeToco';
import { BloqueCategorias } from '@/src/screens/activity/metricas/BloqueCategorias';
import { BloqueSemanas } from '@/src/screens/activity/metricas/BloqueSemanas';
import { BloqueQuienPone } from '@/src/screens/activity/metricas/BloqueQuienPone';
import { useNombres } from '@/src/store/selectors';
import { useFormatos } from '@/src/hooks/useFormatos';

/**
 * Vista «Métricas» de Actividad (T-308): un mes, UNA moneda por vez (nunca se
 * convierte ni se mezcla), y los cuatro bloques. Sólo se monta con el segmento
 * Métricas activo, así no pesa sobre el feed.
 */
export function VistaMetricas() {
  const { monthLabel } = useFormatos();
  const { t } = useTranslation();
  const c = useColors();
  const getUserName = useNombres();
  const m = useMetricas();
  const nombreDe = (id: string) => (esYo(id) ? t('common.you') : getUserName(id));

  return (
    <View testID="metricas-vista" style={styles.vista}>
      <NavegadorDeMes
        testID="metricas-mes"
        activeMonth={m.mes}
        atCurrentMonth={m.esMesActual}
        onChangeMonth={m.setMes}
      />

      {m.moneda === null || m.metricas === null ? (
        <View testID="metricas-vacio" style={styles.vacio}>
          <Text style={[Typography.h3, { color: c.text }]}>{t('activity.metrics.empty_title')}</Text>
          <Text style={[Typography.bodyM, styles.centrado, { color: c.textSecondary }]}>
            {t('activity.metrics.empty_body')}
          </Text>
        </View>
      ) : (
        <>
          {m.monedas.length > 1 && (
            <View testID="metricas-monedas">
              <Segmented
                variant="tabs" scroll borde="ninguno"
                options={m.monedas.map(code => ({ key: code, label: code }))}
                value={m.moneda} onChange={m.setMoneda}
              />
            </View>
          )}
          <BloqueLoQueTeToco
            monto={m.metricas.loQueTeToco}
            mesAnterior={m.metricas.mesAnterior}
            moneda={m.moneda}
            nombreMes={monthLabel(mesAnteriorDe(m.mes))}
            nombreMesActual={monthLabel(m.mes)}
          />
          <BloqueCategorias categorias={m.metricas.categorias} moneda={m.moneda} />
          <BloqueSemanas
            semanas={m.metricas.semanas}
            moneda={m.moneda}
            semanaActual={m.esMesActual ? semanaDe(Date.now()) : null}
          />
          {m.grupoId !== null && (
            <BloqueQuienPone
              filas={m.filasQuienPone}
              grupos={m.grupos}
              grupoId={m.grupoId}
              onElegirGrupo={m.setGrupoId}
              nombreDe={nombreDe}
              moneda={m.moneda}
            />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  vista: { gap: Spacing[3] },
  vacio: { alignItems: 'center', gap: Spacing[2], paddingVertical: Spacing[8], paddingHorizontal: Spacing.screenPad },
  centrado: { textAlign: 'center' },
});

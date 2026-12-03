import React from 'react';
import { StyleSheet, View } from 'react-native';

import { Spacing } from '@/src/constants/spacing';
import { Band, SectionLabel } from '@/src/components/Band';
import { Panel } from '@/src/components/skin/Panel';

/**
 * Marco común de los bloques de Métricas (T-308): tarjeta flotante en Aero,
 * banda plana en Clásico (mismo patrón que MovimientosList). `titulo` ya viene
 * traducido: los reusables no llaman a `t()`.
 */
export function BloqueMetricas({
  titulo, children, accessibilityLabel, testID,
}: {
  titulo: string;
  children: React.ReactNode;
  accessibilityLabel?: string;
  testID?: string;
}) {
  return (
    <Panel>
      <Band noTop>
        <View
          testID={testID}
          accessible={accessibilityLabel ? true : undefined}
          accessibilityLabel={accessibilityLabel}
        >
          <SectionLabel label={titulo} first />
          <View style={styles.cuerpo}>{children}</View>
        </View>
      </Band>
    </Panel>
  );
}

const styles = StyleSheet.create({
  cuerpo: { paddingHorizontal: Spacing.screenPad, paddingBottom: Spacing[4], gap: Spacing[2] },
});

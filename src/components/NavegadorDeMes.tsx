import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { useSkinTokens } from '@/src/skins/useSkin';
import { MarmolPill } from '@/src/components/skin/MarmolPill';
import { hapticSeleccionar } from '@/src/utils/haptics';
import { nextMonth, prevMonth } from '@/src/utils/monthLabel';
import { useFormatos } from '@/src/hooks/useFormatos';

/**
 * Navegador de mes de Personal y de Métricas (T-308) — mármol de fondo, patrón
 * "franja" (PO 2026-09-22): tercera variante, para no repetir la del header
 * ni la de Movimientos en la misma pantalla.
 */
export function NavegadorDeMes({
  activeMonth, atCurrentMonth, onChangeMonth, testID = 'month-nav',
}: {
  activeMonth: string;
  atCurrentMonth: boolean;
  onChangeMonth: (month: string) => void;
  testID?: string;
}) {
  const { monthLabel } = useFormatos();
  const { t } = useTranslation();
  const skin = useSkinTokens();
  const c = skin.colors;

  return (
    <MarmolPill testID={testID} patron="franja" style={styles.monthNav}>
      <Pressable
        testID={`${testID}-anterior`}
        accessibilityLabel={t('common.prev_month')}
        accessibilityRole="button"
        onPress={() => { hapticSeleccionar(); onChangeMonth(prevMonth(activeMonth)); }}
        hitSlop={13}
      >
        <Ionicons name="chevron-back" size={19} color={c.textSecondary} />
      </Pressable>
      <Text style={{ fontSize: 15, fontWeight: '700', color: c.text }}>
        {monthLabel(activeMonth)}
      </Text>
      <Pressable
        testID={`${testID}-siguiente`}
        accessibilityLabel={t('common.next_month')}
        accessibilityRole="button"
        accessibilityState={{ disabled: atCurrentMonth }}
        onPress={() => { hapticSeleccionar(); onChangeMonth(nextMonth(activeMonth)); }}
        disabled={atCurrentMonth}
        hitSlop={13}
        style={{ opacity: atCurrentMonth ? 0.3 : 1 }}
      >
        <Ionicons name="chevron-forward" size={19} color={c.textSecondary} />
      </Pressable>
    </MarmolPill>
  );
}

const styles = StyleSheet.create({
  monthNav: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    overflow: 'hidden',
    // T-121+: paddingTop repone el aire que daba la fila de ajustes (movida
    // al header, PO 2026-09-20) — sin esto el navegador de mes queda pegado
    // al bloque de deuda de arriba.
    paddingHorizontal: Spacing.screenPad, paddingTop: 14, paddingBottom: 16,
  },
});

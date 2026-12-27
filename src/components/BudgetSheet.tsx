import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { Radius } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { useAmountInput } from '@/src/hooks/useAmountInput';
import { BottomSheet } from '@/src/components/Sheet';
import { usePersonalStore } from '@/src/store/personalStore';
import { hapticConfirmar, hapticSeleccionar } from '@/src/utils/haptics';
import { useTranslation } from 'react-i18next';
import { getCurrency } from '@/src/constants/currencies';
import { convertMinor } from '@/src/services/fx';
import { useFx } from '@/src/store/useFx';
import { useColors } from '@/src/skins/useSkin';
import { useFormatos } from '@/src/hooks/useFormatos';

/**
 * **Configurar/editar el presupuesto mensual** (T-137).
 *
 * Antes vivía sólo dentro de Personal (armada la primera vez desde el estado
 * vacío, o reabierta con el engranaje del header). El engranaje del header
 * pasa a llevar siempre a «Yo» (mismo botón en las cuatro tabs) — la edición
 * del presupuesto ya establecido se mudó ahí, a su propia fila. La
 * configuración INICIAL (cuando todavía no hay presupuesto) sigue siendo el
 * estado vacío de Personal, que monta este mismo sheet.
 *
 * Cada apertura parte de lo guardado, no del borrador anterior.
 *
 * Se escribe en la moneda de pantalla (T-313). Si el guardado está en otra, se
 * propone convertido, y mientras el monto sea el propuesto se conserva tal
 * cual: cambiar sólo el toggle no reescribe el presupuesto.
 */
export function BudgetSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { formatMoney } = useFormatos();
  const c = useColors();
  const { t } = useTranslation();
  const budget = usePersonalStore(s => s.budget);
  const setBudget = usePersonalStore(s => s.setBudget);

  const { fx, display } = useFx();

  const guardado = budget.monthlyAmount;
  const inicial = guardado > 0 ? convertMinor(guardado, budget.currency, display, fx) ?? 0 : 0;

  const [includeOwedToMe, setIncludeOwedToMe] = useState(budget.includeOwedToMe);
  const {
    text: budgetInput,
    minor: budgetAmount,
    onChangeText,
    onBlur: onBudgetInputBlur,
    setMinor,
  } = useAmountInput(display, inicial);
  const tocado = useRef(false);
  const propuesto = useRef(inicial);

  useEffect(() => {
    if (!visible) return;
    tocado.current = false;
    setIncludeOwedToMe(budget.includeOwedToMe);
  }, [visible, budget]);
  // Aparte: la cotización puede llegar con la hoja abierta.
  useEffect(() => {
    if (!visible || tocado.current) return;
    propuesto.current = inicial;
    setMinor(inicial);
  }, [visible, inicial, setMinor]);

  function setBudgetInput(raw: string) {
    tocado.current = true;
    onChangeText(raw);
  }

  function handleSave() {
    // Volver a mano al valor propuesto es no haberlo cambiado (T-342). Sin
    // cotización se propone 0, y ahí borrar lo escrito sí cuenta.
    const sinCambios = !tocado.current
      || (propuesto.current > 0 && budgetAmount === propuesto.current);
    const conservar = sinCambios && guardado > 0;
    setBudget({
      currency: conservar ? budget.currency : display,
      monthlyAmount: conservar ? guardado : budgetAmount,
      includeOwedToMe,
      currencyChosen: true,
    });
    hapticConfirmar();
    onClose();
  }

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <Text style={[Typography.h3, { color: c.text, marginBottom: 6 }]}>{t('personal.budget_sheet_title')}</Text>
      <Text style={[Typography.bodyS, { color: c.textSecondary, marginBottom: 20 }]}>
        {t('personal.budget_reset_note')}
      </Text>

      <Text style={[Typography.label, styles.upper, { color: c.textTertiary, marginBottom: 8 }]}>
        {t('personal.amount')}
      </Text>
      <View style={[styles.budgetInput, { backgroundColor: c.bgGrouped, borderColor: c.hair }]}>
        <Text testID="budget-symbol" style={[Typography.bodyM, { color: c.textTertiary }]}>
          {getCurrency(display).symbol}
        </Text>
        <TextInput
          testID="budget-input"
          value={budgetInput}
          onChangeText={setBudgetInput}
          onBlur={onBudgetInputBlur}
          keyboardType="decimal-pad"
          placeholder="0"
          placeholderTextColor={c.textTertiary}
          style={[Typography.bodyM, { flex: 1, color: c.text, padding: 0 }]}
          returnKeyType="done"
        />
      </View>

      {guardado > 0 && budget.currency !== display && (
        <Text style={[Typography.bodyS, styles.stored, { color: c.textSecondary }]}>
          {t('personal.budget_stored_in', { amount: formatMoney(guardado, budget.currency) })}
        </Text>
      )}

      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: includeOwedToMe }}
        onPress={() => { hapticSeleccionar(); setIncludeOwedToMe(v => !v); }}
        style={[styles.toggleRow, { backgroundColor: c.bgGrouped, borderColor: c.hair }]}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[Typography.bodyL, { color: c.text }]}>{t('personal.include_owed')}</Text>
          <Text style={[Typography.bodyS, { color: c.textSecondary }]}>{t('personal.include_owed_sub')}</Text>
        </View>
        <View style={[styles.toggle, { backgroundColor: includeOwedToMe ? c.brand.primary : c.hair }]}>
          <View style={[styles.toggleKnob, includeOwedToMe && [styles.toggleKnobOn, { backgroundColor: c.textOnBrand }]]} />
        </View>
      </Pressable>

      <Pressable testID="budget-save" onPress={handleSave} style={[styles.saveBtn, { backgroundColor: c.brand.primary }]}>
        <Text style={{ fontSize: 15, fontWeight: '700', color: c.textOnBrand }}>{t('personal.save_budget')}</Text>
      </Pressable>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  upper: { textTransform: 'uppercase' },
  budgetInput: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderRadius: Radius.md, borderWidth: 1,
    paddingHorizontal: 16, paddingVertical: 14, marginBottom: 16,
  },
  stored: { marginBottom: 16 },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    borderRadius: Radius.md, borderWidth: 1, padding: 14,
  },
  toggle:      { width: 42, height: 25, borderRadius: 13, padding: 3 },
  toggleKnob:  { width: 19, height: 19, borderRadius: 10, backgroundColor: '#fff' },
  toggleKnobOn:{ transform: [{ translateX: 17 }] },
  // marginBottom (PO 2026-09-21): sin esto el botón quedaba pegado al borde
  // inferior de la hoja — el paddingBottom genérico de BottomSheet alcanza
  // para el resto del contenido, pero no para separar el último elemento.
  saveBtn:     { borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center', marginTop: 16, marginBottom: 12 },
});

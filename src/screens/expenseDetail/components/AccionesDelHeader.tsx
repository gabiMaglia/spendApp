import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';

import { useColors } from '@/src/skins/useSkin';

/**
 * Lápiz y tacho a la derecha del header del Detalle de gasto.
 * T-223: salió de `app/expense/[id].tsx`.
 */
export function AccionesDelHeader({ expenseId, puedeEditar, puedeBorrar, onBorrar }: {
  expenseId: string;
  puedeEditar: boolean;
  puedeBorrar: boolean;
  onBorrar: () => void;
}) {
  const c = useColors();
  const { t } = useTranslation();
  return (
    <View style={styles.headerRight}>
      {/* T-185: en `open`, cualquier miembro — no sólo el creador. El
          borrado del creador (atajo rápido, distinto de la acción de
          abajo que ven todos) sigue siendo sólo suyo. */}
      {puedeEditar && (
        <Pressable
          testID="edit-expense-btn"
          onPress={() => router.push(`/expense/new?expenseId=${expenseId}` as any)}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel={t('expense.edit_title')}
        >
          <Ionicons name="pencil-outline" size={20} color={c.brand.primary} />
        </Pressable>
      )}
      {puedeBorrar && (
        <Pressable
          onPress={onBorrar}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel={t('expense.delete_title')}
        >
          <Ionicons name="trash-outline" size={20} color={c.semantic.negative} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // El margen negativo se come el aire de 12 que cada botón de 44 deja a los
  // lados del ícono de 20: alinea el tacho al borde y le devuelve ancho al título.
  headerRight:{ flexDirection: 'row', alignItems: 'center', marginRight: -12 },
  iconBtn:    { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});

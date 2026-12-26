import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { useUserStore } from '@/src/store/userStore';
import { useColors } from '@/src/skins/useSkin';

/** Miembros del grupo que no estaban en el gasto que se edita (T-328). */
export type NuevosDelReparto = {
  porSumar: string[];
  sumados: string[];
  sumar: (userId: string) => void;
  quitar: (userId: string) => void;
};

/**
 * Al editar en «Partes iguales»: un botón por cada miembro que no participaba,
 * para incluirlo a propósito. Nadie entra solo a un gasto viejo (T-310).
 */
export function SumarMiembros({ porSumar, sumados, sumar, quitar }: NuevosDelReparto) {
  const { t } = useTranslation();
  const c = useColors();
  const getUserName = useUserStore(s => s.getUserName);
  if (porSumar.length + sumados.length === 0) return null;

  const boton = (id: string, clave: string, icono: 'add-circle-outline' | 'remove-circle-outline', alTocar: (id: string) => void) => (
    <Pressable
      key={id}
      testID={`${icono === 'add-circle-outline' ? 'sumar' : 'quitar'}-${id}`}
      accessibilityRole="button"
      onPress={() => alTocar(id)}
      style={styles.fila}
    >
      <Ionicons name={icono} size={22} color={c.brand.primary} />
      <Text style={[Typography.bodyM, { color: c.brand.primary, flex: 1 }]}>{t(clave, { name: getUserName(id) })}</Text>
    </Pressable>
  );

  return (
    <View style={{ borderTopWidth: 1, borderTopColor: c.hair2 }}>
      {sumados.map(id => boton(id, 'expense.split_remove_member', 'remove-circle-outline', quitar))}
      {porSumar.map(id => boton(id, 'expense.split_add_member', 'add-circle-outline', sumar))}
    </View>
  );
}

const styles = StyleSheet.create({
  fila: {
    flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 44,
    paddingHorizontal: Spacing.screenPad, paddingVertical: 10,
  },
});

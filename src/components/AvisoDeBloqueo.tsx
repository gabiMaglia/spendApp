import React from 'react';
import { StyleSheet, Text } from 'react-native';

import { Typography } from '@/src/constants/typography';
import { useColors } from '@/src/skins/useSkin';

/** Por qué no se puede guardar; va justo encima del botón deshabilitado. */
export function AvisoDeBloqueo({ texto }: { texto: string }) {
  const c = useColors();
  return (
    <Text style={[Typography.caption, styles.aviso, { color: c.semantic.negative }]}>{texto}</Text>
  );
}

const styles = StyleSheet.create({
  aviso: { textAlign: 'center', marginBottom: 8 },
});

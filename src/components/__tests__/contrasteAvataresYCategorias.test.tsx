import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { Avatar, AvatarStack } from '@/src/components/Avatar';
import { CuboIcono } from '@/src/components/CuboIcono';
import { Colors } from '@/src/constants/colors';
import { contraste } from '@/src/skins/color';
import { resolveSkin } from '@/src/skins/resolveSkin';
import { useSettingsStore } from '@/src/store/settingsStore';
import { tinteDeCategoria } from '@/src/screens/expense/components/GrillaCategorias';

/**
 * T-330: iniciales y glifo sobre un color pleno se leen en TODA la paleta y en
 * los cuatro temas. Se mira lo que se dibuja, no una tabla aparte.
 */
let mockScheme: 'light' | 'dark' = 'light';
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => mockScheme }));

// Vueltas de sobra: cubre cualquier paleta de hasta 24 colores.
const HUES = Array.from({ length: 24 }, (_, i) => i);

function iniciales(hue: number) {
  const r = render(<Avatar name="Ana López" hue={hue} />);
  const texto = r.getByText('AL');
  return {
    tinta: StyleSheet.flatten(texto.props.style).color as string,
    fondo: StyleSheet.flatten(texto.parent!.parent!.props.style).backgroundColor as string,
  };
}

describe.each(['default', 'aero'] as const)('skin %s', id => {
  describe.each(['light', 'dark'] as const)('%s', scheme => {
    beforeEach(() => {
      mockScheme = scheme;
      useSettingsStore.setState({ skin: id });
    });
    const { colors } = resolveSkin(id, scheme);

    it.each(HUES)('iniciales del avatar, color %i: 4,5:1 o más', hue => {
      const { tinta, fondo } = iniciales(hue);
      expect(contraste(tinta, fondo)).toBeGreaterThanOrEqual(4.5);
    });

    it('el «+N» de la pila: 4,5:1 o más', () => {
      const r = render(<AvatarStack people={[{ name: 'A' }, { name: 'B' }]} max={1} />);
      const tinta = StyleSheet.flatten(r.getByText('+1').props.style).color as string;
      expect(contraste(tinta, Colors[scheme].surfaceSunken)).toBeGreaterThanOrEqual(4.5);
    });

    const categorias = [
      ...Object.keys(colors.category).map(k => [k, tinteDeCategoria(colors.category, k)]),
      ['income', colors.semantic.positive],
    ];

    it.each(categorias)('glifo de la categoría elegida %s: 3:1 o más', (categoria, tinte) => {
      const r = render(<CuboIcono categoria={categoria} tinte={tinte} resaltado />);
      const [glifo] = r.UNSAFE_getAllByProps({ variante: 'b' });
      expect(contraste(glifo.props.sobreColor, tinte)).toBeGreaterThanOrEqual(3);
    });
  });
});

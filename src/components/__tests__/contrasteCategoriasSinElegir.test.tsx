import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { Path } from 'react-native-svg';

import { CuboIcono } from '@/src/components/CuboIcono';
import { EventoIcono } from '@/src/screens/activity/components/EventoIcono';
import { contraste } from '@/src/skins/color';
import { resolveSkin } from '@/src/skins/resolveSkin';
import { useSettingsStore } from '@/src/store/settingsStore';
import { tinteDeCategoria } from '@/src/screens/expense/components/GrillaCategorias';

/**
 * T-339: el trazo de la categoría sin elegir se lee (3:1) sobre su fondo real:
 * el relleno suave, sobre el fondo suave, sobre la superficie más oscura. Se
 * mira lo que se dibuja.
 */
let mockScheme: 'light' | 'dark' = 'light';
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => mockScheme }));

/** `frente` (hex o rgba) compuesto sobre `fondo` hex. */
function sobre(frente: string, fondo: string): string {
  const rgba = /rgba\(([^)]+)\)/.exec(frente);
  if (!rgba) return frente;
  const [r, g, b, a] = rgba[1].split(',').map(Number);
  const base = [1, 3, 5].map(i => parseInt(fondo.slice(i, i + 2), 16));
  return '#' + [r, g, b].map((v, i) => Math.round(v * a + base[i] * (1 - a)).toString(16).padStart(2, '0')).join('');
}

const trazos = (r: ReturnType<typeof render>) => r.UNSAFE_getAllByType(Path).map(p => p.props);

describe.each(['default', 'aero'] as const)('skin %s', id => {
  describe.each(['light', 'dark'] as const)('%s', scheme => {
    beforeEach(() => {
      mockScheme = scheme;
      useSettingsStore.setState({ skin: id });
    });
    const { colors } = resolveSkin(id, scheme);
    const categorias = [
      ...Object.keys(colors.category).map(k => [k, tinteDeCategoria(colors.category, k)]),
      ['income', colors.semantic.positive],
    ];

    /** Lo dibujado sobre `cajaSuave` en la superficie más oscura y en la más clara. */
    function revisar(dibujados: any[], cajaSuave: string, tinte: string) {
      const relleno = dibujados[0].fill as string;
      for (const superficie of [colors.surfaceSunken, colors.surface]) {
        const fondo = sobre(relleno, sobre(cajaSuave, superficie));
        for (const { stroke } of dibujados) {
          if (scheme === 'light') expect(contraste(stroke, fondo)).toBeGreaterThanOrEqual(3);
          else expect(stroke).toBe(tinte);
        }
      }
    }

    it.each(categorias)('cubo sin elegir de %s', (categoria, tinte) => {
      const r = render(<CuboIcono categoria={categoria} tinte={tinte} testID="cubo" />);
      const caja = StyleSheet.flatten(r.getByTestId('cubo').props.style).backgroundColor as string;
      revisar(trazos(r), caja, tinte);
    });

    it.each(categorias)('fila de Actividad de %s', (categoria, tinte) => {
      const r = render(<EventoIcono categoria={categoria} />);
      const caja = StyleSheet.flatten(r.getByTestId('evento-icono').props.style).backgroundColor as string;
      revisar(trazos(r), caja, tinte);
    });
  });
});

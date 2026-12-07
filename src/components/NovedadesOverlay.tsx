import React, { useEffect } from 'react';
import { StyleSheet, Text, useWindowDimensions } from 'react-native';
import Animated, {
  Easing, cancelAnimation, interpolate, interpolateColor, runOnJS,
  useAnimatedStyle, useSharedValue, withRepeat, withTiming,
} from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { Typography } from '@/src/constants/typography';
import { useAnimacionesReducidas } from '@/src/hooks/useAnimacionesReducidas';
import { useColors } from '@/src/skins/useSkin';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';
import { medirCampana } from '@/src/utils/campanaRegistro';

// Tiempos y medidas de la maqueta aprobada (engram/plans/T-309-maqueta.html).
const LADO_MAX = 132;
const MS_ENTRADA = 200;
const MS_QUIETO = 600; // mínimo visible aunque la sync termine antes
const MS_VIAJE = 450;
const LADO_FINAL = 14; // el cuadradito de la campana
const CURVA_VIAJE = Easing.bezier(0.4, 0, 0.2, 1);
const CURVA_ENTRADA = Easing.bezier(0.2, 0.8, 0.2, 1);

/**
 * T-309: «Buscando novedades…» al abrir la app desde la push. Un cuadrado
 * blanco entra al centro, queda quieto y viaja en curva hasta la campana
 * (medida de verdad), donde se vuelve el spinner. No toca la sync: sólo
 * apaga `animando` al aterrizar; el estado de la búsqueda vive en el store.
 */
export function NovedadesOverlay() {
  const animando = useNovedadesEnCamino(s => s.animando);
  return animando ? <Cuadrado /> : null;
}

function Cuadrado() {
  const c = useColors();
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const reducida = useAnimacionesReducidas();
  const terminar = useNovedadesEnCamino(s => s.terminarAnimacion);

  const lado = Math.min(LADO_MAX, width * 0.4);
  const x0 = (width - lado) / 2;
  const y0 = (height - lado) / 2;

  const entrada = useSharedValue(0);
  const viaje = useSharedValue(0);
  const giro = useSharedValue(0);
  const x1 = useSharedValue(x0);
  const y1 = useSharedValue(y0);

  useEffect(() => {
    // `null`: todavía no se sabe si el sistema pide reducir movimiento.
    if (reducida === null) return;
    // Sin viaje: la campana ya muestra el spinner directo.
    if (reducida) { terminar(); return; }

    let vivo = true;
    giro.value = withRepeat(withTiming(360, { duration: 800, easing: Easing.linear }), -1);
    entrada.value = withTiming(1, { duration: MS_ENTRADA, easing: CURVA_ENTRADA });
    // La campana se mide AL PARTIR, no al montar: en arranque en frío las tabs
    // (y su header) pueden montar después que el overlay.
    const salida = setTimeout(() => {
      void medirCampana({ ancho: width, alto: height }).then(r => {
        if (!vivo) return;
        // Sin campana a la vista el cuadrado se achica donde está y se va.
        if (r) {
          x1.value = r.x + (r.ancho - LADO_FINAL) / 2;
          y1.value = r.y + (r.alto - LADO_FINAL) / 2;
        }
        viaje.value = withTiming(
          1, { duration: MS_VIAJE, easing: CURVA_VIAJE },
          fin => { if (fin) runOnJS(terminar)(); },
        );
      });
    }, MS_ENTRADA + MS_QUIETO);
    return () => {
      vivo = false; clearTimeout(salida);
      cancelAnimation(giro); cancelAnimation(viaje); cancelAnimation(entrada);
    };
    // Una sola vez por tap: las dimensiones no se re-miden a mitad de viaje.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reducida]);

  const scrim = useAnimatedStyle(() => ({ opacity: entrada.value * (1 - viaje.value) }));
  const caja = useAnimatedStyle(() => {
    const v = viaje.value;
    const medioX = x0 + (x1.value - x0) * 0.55;
    const medioY = Math.min(y0, y1.value) + (y0 - y1.value) * 0.18;
    return {
      opacity: entrada.value,
      left: interpolate(v, [0, 0.5, 1], [x0, medioX, x1.value]),
      top: interpolate(v, [0, 0.5, 1], [y0, medioY, y1.value]),
      width: interpolate(v, [0, 0.5, 1], [lado, lado * 0.4, LADO_FINAL]),
      height: interpolate(v, [0, 0.5, 1], [lado, lado * 0.4, LADO_FINAL]),
      borderRadius: interpolate(v, [0, 0.5, 1], [22, 10, 3.5]),
      backgroundColor: interpolateColor(v, [0, 1], [c.surface, c.brand.primary]),
      transform: [{ scale: interpolate(entrada.value, [0, 1], [0.92, 1]) }],
    };
  });
  const texto = useAnimatedStyle(() => ({ opacity: interpolate(viaje.value, [0, 0.3], [1, 0], 'clamp') }));
  const anillo = useAnimatedStyle(() => ({
    opacity: interpolate(viaje.value, [0, 0.4], [1, 0], 'clamp'),
    transform: [{ rotate: `${giro.value}deg` }],
  }));

  return (
    <Animated.View testID="novedades-overlay" pointerEvents="none" style={styles.fill}>
      <Animated.View style={[styles.fill, { backgroundColor: c.velo }, scrim]} />
      <Animated.View style={[styles.caja, caja]}>
        <Animated.View
          style={[styles.anillo, { borderColor: c.surfaceSunken, borderTopColor: c.brand.primary }, anillo]}
        />
        <Animated.View style={texto}>
          <Text numberOfLines={1} style={[Typography.caption, styles.texto, { color: c.text }]}>
            {t('notifications.searching_title')}
          </Text>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject, zIndex: 1000, elevation: 1000 },
  caja: {
    position: 'absolute', alignItems: 'center', justifyContent: 'center', gap: 12, overflow: 'hidden',
    boxShadow: '0 10px 30px rgba(15,23,32,0.18)',
  },
  anillo: { width: 30, height: 30, borderRadius: 15, borderWidth: 3 },
  texto: { fontWeight: '600' },
});

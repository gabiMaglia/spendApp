import React, { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing, FadeIn, FadeOut, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Typography } from '@/src/constants/typography';
import { useColors } from '@/src/skins/useSkin';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';
import { registrarCampana } from '@/src/utils/campanaRegistro';

/**
 * Campanita con el contador de avisos sin leer.
 *
 * El número es el acuse de recibo LOCAL: cuántos avisos de este teléfono no se
 * miraron todavía. No viaja a ningún lado (decisión del PO).
 *
 * T-309: tras tocar la push remota la campana pasa a spinner (el cuadradito
 * que llegó volando) mientras se buscan las novedades, y a «!» si la búsqueda
 * falló — en ese caso tocarla reintenta en vez de abrir la bandeja.
 */
export function NoticeBell({ unread, onPress }: { unread: number; onPress: () => void }) {
  const c = useColors();
  const { t } = useTranslation();
  const estado = useNovedadesEnCamino(s => s.estado);
  const animando = useNovedadesEnCamino(s => s.animando);
  const reintentar = useNovedadesEnCamino(s => s.reintentar);
  const ref = useRef<View>(null);

  useEffect(() => registrarCampana(ref), []);

  // Con el cuadrado grande todavía en vuelo la campana queda como estaba: el
  // cuadrado aterriza encima y recién ahí toma el estado que corresponda.
  const visible = animando ? 'idle' : estado;

  // El fundido sólo cuando la campana VUELVE de un spinner/«!» (en el primer
  // montaje de cada tab no parpadea, ni suma un nodo al árbol del header).
  // Queda pegado mientras sigue quieta, para no remontarla al cambiar el contador.
  const previo = useRef(visible);
  const conFundido = useRef(false);
  if (visible !== 'idle') conFundido.current = false;
  else if (previo.current !== 'idle') conFundido.current = true;
  useEffect(() => { previo.current = visible; }, [visible]);

  const label = visible === 'error' ? t('notifications.search_failed')
    : visible === 'buscando' ? t('notifications.searching')
    : t('notifications.inbox_open');

  const campana = (
    <>
      <Ionicons
        name={unread > 0 ? 'notifications' : 'notifications-outline'}
        size={22}
        color={unread > 0 ? c.brand.primary : c.textSecondary}
      />
      {unread > 0 && (
        <View testID="notice-badge" style={[styles.badge, { backgroundColor: c.semantic.negative }]}>
          <Text style={[Typography.caption, styles.badgeText, { color: c.textOnSemantic }]}>
            {/* Más de 99 no aporta: el número se vuelve ilegible y da igual. */}
            {unread > 99 ? '99+' : unread}
          </Text>
        </View>
      )}
    </>
  );

  return (
    <Pressable
      ref={ref}
      collapsable={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID="notice-bell"
      onPress={visible === 'error' ? reintentar : onPress}
      hitSlop={8}
      style={styles.root}
    >
      {visible === 'buscando' && <Cuadradito color={c.brand.primary} />}
      {visible === 'error' && (
        <Animated.View
          entering={FadeIn.duration(120)} testID="notice-error"
          style={[styles.error, { backgroundColor: c.semantic.negative }]}
        >
          <Text style={[styles.errorTexto, { color: c.textOnSemantic }]}>!</Text>
        </Animated.View>
      )}
      {visible === 'idle' && (conFundido.current
        ? <Animated.View entering={FadeIn.duration(180)} style={styles.glifo}>{campana}</Animated.View>
        : campana)}
    </Pressable>
  );
}

/** El mismo cuadrado de 14 px del viaje, girando: ES el spinner. */
function Cuadradito({ color }: { color: string }) {
  const giro = useSharedValue(0);
  useEffect(() => {
    giro.value = withRepeat(withTiming(360, { duration: 900, easing: Easing.linear }), -1);
    return () => cancelAnimation(giro);
  }, [giro]);
  const estilo = useAnimatedStyle(() => ({ transform: [{ rotate: `${giro.value}deg` }] }));
  return (
    <Animated.View
      testID="notice-spinner"
      exiting={FadeOut.duration(120)}
      style={[styles.cuadradito, { backgroundColor: color }, estilo]}
    />
  );
}

const styles = StyleSheet.create({
  // Mismo footprint que el avatar y el selector de moneda (36) para que los
  // 3 controles del header queden del mismo tamaño visual (T-050).
  root:      { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  glifo:     { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  cuadradito: { width: 14, height: 14, borderRadius: 3.5 },
  error: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  errorTexto: { fontWeight: '800', fontSize: 16, lineHeight: 20 },
  badge: {
    position: 'absolute', top: 0, right: 0,
    minWidth: 16, height: 16, borderRadius: 8,
    paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { fontWeight: '700', fontSize: 10, lineHeight: 14 },
});

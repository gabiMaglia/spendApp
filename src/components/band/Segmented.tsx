import React from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { IconoGlifo } from '@/src/components/IconoGlifo';
import type { IdGlifo } from '@/src/components/glifos';

import { Spacing } from '@/src/constants/spacing';
import { useSkinTokens } from '@/src/skins/useSkin';
import { useC } from '@/src/components/band/BandBase';
import { PestanasConScroll } from '@/src/components/band/PestanasConScroll';
import { hapticSeleccionar } from '@/src/utils/haptics';

/**
 * Control segmentado.
 *
 * `control` — la pastilla, para elegir DENTRO de un formulario (cómo dividir un
 * gasto, qué tema, qué idioma). `tabs` — para separar el contenido de una PANTALLA
 * (Gasto/Ingreso, Mi QR/Escanear, Activos/Archivados, la Bandeja, los filtros de
 * Actividad). Son dos trabajos distintos y por eso son dos looks.
 *
 * **`tabs` es la «T invertida»** (PO, 2026-09-12): una línea fina de borde a borde abajo
 * y una vertical entre celdas que baja a tocarla (⊥); ícono y texto flotando en el
 * centro de cada celda; la activa con fondo hundido y texto pleno. Va de borde a borde:
 * quien la usa no le pone padding lateral. Todas las pestañas de la app pasan por acá —
 * `src/__tests__/pestanasUnificadas.test.ts` lo fija.
 */
export type SegmentedVariant = 'control' | 'tabs';

export function Segmented<T extends string>({
  options, value, onChange, compact, variant = 'control', scroll, fondo, borde = 'abajo', style,
}: {
  /** `icon` sólo se dibuja en `tabs`; en `control` no hay lugar. */
  options: { key: T; label: string; icon?: keyof typeof Ionicons.glyphMap; /** Glifo propio de trazo; gana sobre `icon`. */ glifo?: IdGlifo }[];
  value: T;
  onChange: (v: T) => void;
  compact?: boolean;
  /** Sólo `control`: márgenes de quien lo pone, sin sumar un View envoltorio (T-216 cuenta nodos). */
  style?: ViewStyle;
  variant?: SegmentedVariant;
  /**
   * Para cuando las opciones son muchas y de largo variable —los filtros por
   * grupo de Actividad—. Sin esto, N pestañas con `flex: 1` se aprietan hasta
   * que los nombres se cortan.
   */
  scroll?: boolean;
  /**
   * Con `scroll`: color del fondo sobre el que están las pestañas, para que el
   * fundido del borde se confunda con él. Default: el fondo de pantalla (`bg`) en
   * Clásico y la pista hundida en Aero; quien las pone sobre una tarjeta pasa el de la tarjeta.
   */
  fondo?: string;
  /**
   * Sólo aplica a `variant="tabs"`. La "T invertida" nace con el trazo
   * horizontal ABAJO (default `'abajo'`, sin cambios). Grupos (T-108) la pega
   * al primer elemento de su lista — ahí el borde tiene que ir ARRIBA, si no
   * quedan dos líneas donde tiene que haber una (mismo criterio que
   * `Band noTop`). Actividad (T-108, agregado del PO) quiere las DOS
   * (`'ambos'`). Grupos (PO 2026-09-20, revierte el 'arriba' de T-108) no
   * quiere ninguna, ahora que el selector queda pegado a los casilleros de
   * arriba (`'ninguno'`). El resto de la app no pasa esta prop y no cambia.
   */
  borde?: 'abajo' | 'arriba' | 'ambos' | 'ninguno';
}) {
  const c = useC();
  // Tic de selección como el control nativo de iOS; la opción ya elegida no lo da.
  const elegir = (k: T) => { if (k !== value) hapticSeleccionar(); onChange(k); };
  const skin = useSkinTokens();

  // Aero (etapa 2): las pestañas pasan de «T invertida» de borde a borde a un
  // selector de píldora con margen; la activa, tarjeta blanca con sombra suave.
  if (variant === 'tabs' && skin.flags.soft) {
    const items = (medir?: (k: string) => (e: LayoutChangeEvent) => void) => options.map(o => {
      const on = o.key === value;
      const color = on ? c.text : c.textTertiary;
      return (
        <Pressable
          key={o.key}
          accessibilityRole="tab"
          accessibilityState={{ selected: on }}
          onPress={() => elegir(o.key)}
          onLayout={medir?.(o.key)}
          style={[
            scroll ? styles.pillItemScroll : styles.pillItem,
            compact && styles.pillItemCompact,
            on && { backgroundColor: c.surface, boxShadow: skin.elevation.e1.boxShadow },
          ]}
        >
          {iconoDeOpcion(o, compact, color)}
          <Text numberOfLines={1} style={{ fontSize: compact ? 12 : 13.5, fontWeight: on ? '700' : '500', color }}>
            {o.label}
          </Text>
        </Pressable>
      );
    });
    const pista = [
      styles.pillWrap,
      { marginHorizontal: skin.space.inset, backgroundColor: c.surfaceSunken, borderColor: c.hair },
    ];
    return (
      <View testID="segmented-tabs-wrap" style={pista}>
        {scroll
          ? (
            <PestanasConScroll value={value} fondo={fondo ?? c.surfaceSunken} contentContainerStyle={styles.pillScroll}>
              {medir => items(medir)}
            </PestanasConScroll>
          )
          : items()}
      </View>
    );
  }

  if (variant === 'tabs') {
    const items = (medir?: (k: string) => (e: LayoutChangeEvent) => void) => options.map((o, i) => {
      const on = o.key === value;
      const color = on ? c.text : c.textTertiary;
      return (
        <Pressable
          key={o.key}
          accessibilityRole="tab"
          accessibilityState={{ selected: on }}
          onPress={() => elegir(o.key)}
          onLayout={medir?.(o.key)}
          style={[
            scroll ? styles.tabsItemScroll : styles.tabsItem,
            // `compact`: un selector SECUNDARIO (p.ej. el sub-modo de porcentaje
            // debajo del modo de reparto, T-103.D) sigue siendo "T invertida" pero
            // más chico, para que la jerarquía entre el principal y el secundario
            // se lea sin salir del look unificado.
            compact && styles.tabsItemCompact,
            // El trazo vertical de la T, de alto completo para que toque la línea de abajo.
            // Fijas: entre celdas (a la izquierda de toda celda salvo la primera). En scroll:
            // a la derecha de CADA celda — si no, la última queda abierta y su fondo de
            // activa termina en el aire (se vio en Actividad con un solo filtro).
            scroll
              ? { borderRightWidth: 1, borderRightColor: c.hair }
              : i > 0 && { borderLeftWidth: 1, borderLeftColor: c.hair },
            { backgroundColor: on ? c.bgGrouped : 'transparent' },
          ]}
        >
          {iconoDeOpcion(o, compact, color)}
          <Text numberOfLines={1} style={{ fontSize: compact ? 12 : 13.5, fontWeight: on ? '700' : '500', color }}>
            {o.label}
          </Text>
        </Pressable>
      );
    });

    const estiloBorde = borde === 'ambos'
      ? { borderTopWidth: 1, borderTopColor: c.hair, borderBottomColor: c.hair }
      : borde === 'arriba'
      ? { borderBottomWidth: 0, borderTopWidth: 1, borderTopColor: c.hair }
      : borde === 'ninguno'
      ? { borderTopWidth: 0, borderBottomWidth: 0 }
      : { borderTopWidth: 0, borderBottomColor: c.hair };

    if (scroll) {
      return (
        <View testID="segmented-tabs-wrap" style={[styles.tabsWrap, estiloBorde]}>
          <PestanasConScroll value={value} fondo={fondo ?? c.bg}>
            {medir => items(medir)}
          </PestanasConScroll>
        </View>
      );
    }
    return (
      <View testID="segmented-tabs-wrap" style={[styles.tabsWrap, estiloBorde]}>{items()}</View>
    );
  }

  return (
    <View style={[styles.segWrap, { backgroundColor: c.hair2, borderRadius: compact ? 9 : 11 }, style]}>
      {options.map(o => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="button"
            onPress={() => elegir(o.key)}
            style={[
              compact ? styles.segTabCompact : styles.segTab,
              on && {
                backgroundColor: c.surface,
                boxShadow: '0 1px 2px rgba(20,25,20,0.12)',
              },
            ]}
          >
            <Text
              style={{
                fontSize: compact ? 11.5 : 13,
                fontWeight: on ? '700' : '500',
                color: on ? c.text : c.textTertiary,
              }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  segWrap: { flexDirection: 'row', padding: 4, gap: 4 },
  // Aero: pista redondeada con las pestañas como píldoras.
  pillWrap: {
    flexDirection: 'row', padding: 4, gap: 4, borderRadius: 18, borderWidth: 1,
    marginTop: Spacing[3], marginBottom: Spacing[1],
  },
  pillItem: {
    flex: 1, height: 40, borderRadius: 14, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 8,
  },
  pillItemCompact: { height: 32, gap: 5 },
  pillItemScroll: {
    height: 40, borderRadius: 14, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: Spacing[4],
  },
  pillScroll: { gap: 4 },
  // Variante `tabs` («T invertida»): de borde a borde, sin caja ni sombra. La línea de
  // abajo y los trazos verticales entre celdas son toda la estructura.
  tabsWrap: { flexDirection: 'row', borderBottomWidth: 1 },
  tabsItem: {
    flex: 1, height: 48, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 8,
  },
  tabsItemCompact: { height: 36, gap: 5 },
  // En scroll la celda se dimensiona a su contenido: `flex: 1` adentro de un
  // ScrollView horizontal colapsa a cero.
  tabsItemScroll: {
    height: 48, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: Spacing.screenPad,
  },
  segTab: {
    flex: 1, height: 32, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center',
  },
  segTabCompact: {
    paddingHorizontal: 11, paddingVertical: 6, borderRadius: 7,
    alignItems: 'center', justifyContent: 'center',
  },
});

function iconoDeOpcion(o: { icon?: keyof typeof Ionicons.glyphMap; glifo?: IdGlifo }, compact: boolean | undefined, color: string) {
  const tamano = compact ? 14 : 16;
  if (o.glifo) return <IconoGlifo glifo={o.glifo} color={color} modo="trazo" tamano={tamano} />;
  return o.icon ? <Ionicons name={o.icon} size={tamano} color={color} /> : null;
}

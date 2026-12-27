import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Typography } from '@/src/constants/typography';
import type { StatItem } from '@/src/components/Band';
import { EtiquetaDeStat, Tocable } from '@/src/components/band/StatTocable';
import { MontoRodante } from '@/src/components/MontoRodante';
import type { MontoRegistry } from '@/src/utils/montoRodanteRegistry';
import { useSkinTokens } from '@/src/skins/useSkin';
import { Panel } from './Panel';

/**
 * **Estadísticas como tarjetas sueltas** (Aero, PO 2026-09-26: «separá más
 * los bloques, hacelos redondos, no unidos»). Cada fila de `rows` es una
 * línea de tarjetas del mismo ancho, con aire entre ellas y entre filas.
 *
 * Solo tiene sentido con un skin `soft`: quien llama elige entre esto y la
 * banda de siempre (`StatLead`/`SplitStat`) según `skin.flags.soft`.
 */
export function StatCards({
  rows, testID = 'stat-cards', registry,
}: {
  rows: StatItem[][];
  testID?: string;
  /** Sólo para tests: registro inyectable de `MontoRodante`. */
  registry?: MontoRegistry;
}) {
  const skin = useSkinTokens();
  const c = skin.colors;
  const gap = skin.space.gapPanel;
  const gapFila = skin.space.gapInline;

  return (
    <View testID={testID} style={{ paddingHorizontal: skin.space.inset, marginTop: gap, gap }}>
      {rows.map((fila, i) => (
        <View key={i} style={[styles.fila, { gap: gapFila }]}>
          {fila.map(it => (
            <Panel
              key={it.label}
              testID="stat-card"
              nivel="e2"
              style={{ flex: 1, marginHorizontal: 0, marginTop: 0 }}
            >
              <Tocable it={it} style={{ padding: skin.space.padPanel, gap: 2 }}>
                <EtiquetaDeStat it={it} color={c.textTertiary} />
                {it.id ? (
                  <MontoRodante
                    id={it.id}
                    minor={it.minor ?? 0}
                    code={it.code}
                    style={[Typography.amountM, { color: it.color ?? c.text }]}
                    registry={registry}
                    pending={it.pending}
                    pendingAccessibilityLabel={it.pendingLabel}
                  />
                ) : (
                  <Text
                    style={[Typography.amountM, { color: it.color ?? c.text }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.75}
                    accessibilityLabel={it.pending ? it.pendingLabel : undefined}
                  >
                    {it.pending ? '--' : it.value}
                  </Text>
                )}
              </Tocable>
            </Panel>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fila: { flexDirection: 'row' },
});

import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useHeaderColapsable } from '@/src/hooks/useHeaderColapsable';
import { useRellenoBarraPestanas } from '@/src/hooks/useRellenoBarraPestanas';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { useSettingsStore } from '@/src/store/settingsStore';
import { esYo } from '@/src/store/identityAlias';
import { contarSinVer } from '@/src/screens/activity/utils/sinVer';
import { useMarcarActividadVista } from '@/src/screens/activity/hooks/useMarcarActividadVista';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useActivityFeed } from '@/src/store/selectors';
import { TabHeader } from '@/src/components/TabHeader';
import { useHeaderPadding, useLimiteContenido } from '@/src/components/CollapsibleHeader';

import { useActivityFilter } from '@/src/screens/activity/hooks/useActivityFilter';
import { useActivityPagination } from '@/src/screens/activity/hooks/useActivityPagination';
import { VerMasFooter } from '@/src/components/VerMasFooter';
import { useActivitySections } from '@/src/screens/activity/hooks/useActivitySections';
import { useActivityTrust } from '@/src/screens/activity/hooks/useActivityTrust';
import { useRestoreExpense } from '@/src/screens/activity/hooks/useRestoreExpense';
import { ActivitySearchBar } from '@/src/screens/activity/components/ActivitySearchBar';
import { Segmented } from '@/src/components/Band';
import { VistaMetricas } from '@/src/screens/activity/metricas/VistaMetricas';
import { ActivityFilterTabs } from '@/src/screens/activity/components/ActivityFilterTabs';
import {
  buildActivityFlatItems, ActivityFeedItem, ActivityEmptyState, type ActivityFlatItem,
} from '@/src/screens/activity/components/ActivityFeedList';
import { useColors } from '@/src/skins/useSkin';
import { useContadorDeRenders } from '@/src/hooks/useContadorDeRenders';

// FlashList (T-154) no es un componente Animated por sí solo — este es el
// patrón estándar de la librería para engancharla al `useAnimatedScrollHandler`
// de Reanimated que ya usa `useHeaderColapsable`, sin tocar ese hook.
const AnimatedFlashList = Animated.createAnimatedComponent(FlashList<ActivityFlatItem>);

export default function ActivityScreen() {
  const { t } = useTranslation();
  // T-308: el segmento no se persiste; al entrar siempre Movimientos.
  const [vista, setVista] = useState<'feed' | 'metricas'>('feed');
  const enMetricas = vista === 'metricas';
  // Pegado al header como en Grupos/Amigos (PO 2026-09-27): sin aire arriba.
  const headerPad = useHeaderPadding(0);
  const limiteContenido = useLimiteContenido();
  const c = useColors();
  const { currentUser } = useAuthStore();
  const getUserName = useUserStore(s => s.getUserName);
  const { scrollHandler, progress, contenidoMinimo, alMedirScroll } = useHeaderColapsable();
  // Aero: la barra flota sobre el contenido; su alto queda libre abajo (T-227).
  const barra = useRellenoBarraPestanas();

  const restaurar = useRestoreExpense(currentUser);
  const feed = useActivityFeed(currentUser?.id ?? '');

  const { query, setQuery, activeFilter, setActiveFilter, allGroupNames, filteredFeed } = useActivityFilter(feed);
  // Paginado sobre el resultado filtrado: separadores de día se arman con la
  // porción visible, así nunca queda un encabezado sin ítems.
  const { visibles, restantes, verMas } = useActivityPagination(filteredFeed, `${activeFilter}|${query}`);
  const { sections, todayEvents } = useActivitySections(visibles);
  // «N sin ver» (PO 2026-09-29): sólo lo de otros llegado después de la última
  // vez que salí de esta pestaña; se marca al salir (`useMarcarActividadVista`).
  const vistaHasta = useSettingsStore(s => s.actividadVistaHasta);
  const todayNewCount = contarSinVer(todayEvents, vistaHasta, esYo);
  useMarcarActividadVista();
  const trustFor = useActivityTrust(filteredFeed);

  useContadorDeRenders('Actividad', {
    feedCount: feed.length, filteredCount: filteredFeed.length, activeFilter, query,
  });

  const feedIsEmpty = feed.length === 0;
  const filteredIsEmpty = feed.length > 0 && filteredFeed.length === 0;
  const items = enMetricas || filteredIsEmpty || feedIsEmpty
    ? []
    : buildActivityFlatItems(sections, t('activity.section_today'));

  // Sin 'bottom': la tab bar ya reserva el inset del sistema (_layout.tsx); contarlo acá dejaba una franja muerta entre el contenido y la barra.
  return (
    <SafeAreaView edges={[]} style={[styles.safe, { backgroundColor: c.bg }]}>
      {/* T-219b: el margen bajo la barra (`useLimiteContenido`) va en ESTE View,
          nunca en el `style` del AnimatedFlashList — Reanimated le pasa `style`
          como array y FlashList v2 lo mezcla con spread de objeto: el margen se pierde. */}
      <View style={[styles.lista, limiteContenido]}>
        <AnimatedFlashList
          onLayout={alMedirScroll}
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={scrollHandler}
          contentContainerStyle={[{ paddingBottom: 120 + barra, flexGrow: 1 }, contenidoMinimo]}
          data={items}
          keyExtractor={(it) => it.id}
          getItemType={(it) => it.kind}
          renderItem={({ item }) => (
            <ActivityFeedItem
              item={item}
              todayNewCount={todayNewCount}
              getUserName={getUserName}
              currentUserId={currentUser?.id ?? ''}
              onRestore={restaurar}
              trustFor={trustFor}
            />
          )}
          // T-219: el offset del header vive acá, no en contentContainerStyle —
          // FlashList v2 posiciona su canvas virtualizado (la primera fila,
          // "Hoy") midiendo dónde termina el ListHeaderComponent, no leyendo el
          // padding de la lista como hacía Animated.ScrollView antes de T-154.
          ListHeaderComponentStyle={{ paddingTop: headerPad }}
          ListHeaderComponent={
            <>
              <Segmented
                style={styles.vista}
                value={vista}
                onChange={setVista}
                options={[
                  { key: 'feed', label: t('activity.metrics.tab_feed') },
                  { key: 'metricas', label: t('activity.metrics.tab_metrics') },
                ]}
              />

              {enMetricas ? <VistaMetricas /> : (
                <>
                  <ActivityFilterTabs
                    allGroupNames={allGroupNames}
                    value={activeFilter}
                    onChange={setActiveFilter}
                  />

                  {/* PO 2026-09-27: la búsqueda va debajo de las pestañas, no arriba. */}
                  <ActivitySearchBar value={query} onChangeText={setQuery} />
                </>
              )}
            </>
          }
          ListFooterComponent={
            !enMetricas && restantes > 0
              ? <VerMasFooter label={t('activity.see_more', { count: restantes })} onPress={verMas} />
              : null
          }
          ListEmptyComponent={
            enMetricas ? null : <ActivityEmptyState feedIsEmpty={feedIsEmpty} activeFilter={activeFilter} />
          }
        />
      </View>

      <TabHeader title={t('activity.title')} progress={progress} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  lista: { flex: 1 },
  vista: { marginHorizontal: Spacing.screenPad, marginVertical: Spacing[2] },
});

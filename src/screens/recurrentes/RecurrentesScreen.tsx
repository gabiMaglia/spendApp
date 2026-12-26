import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Spacing } from '@/src/constants/spacing';
import { SectionLabel } from '@/src/components/Band';
import { DetailHeader, useRellenoDetailHeader } from '@/src/components/CollapsibleHeader';
import { EmptyState } from '@/src/components/EmptyState';
import { useAuthStore } from '@/src/store/authStore';
import { useColors } from '@/src/skins/useSkin';
import { TarjetaRecurrente } from '@/src/screens/recurrentes/components/TarjetaRecurrente';
import { useAccionesDeRecurrente } from '@/src/screens/recurrentes/hooks/useAccionesDeRecurrente';
import { useRecurrentes, type Recurrente } from '@/src/screens/recurrentes/hooks/useRecurrentes';

/** Gastos recurrentes: ver, pausar y cancelar (T-312). */
export default function RecurrentesScreen() {
  const c = useColors();
  const { t } = useTranslation();
  const relleno = useRellenoDetailHeader();
  const userId = useAuthStore(s => s.currentUser?.id) ?? '';
  const items = useRecurrentes();
  const { alternar, cancelar } = useAccionesDeRecurrente();

  const seccion = (titulo: string, lista: Recurrente[]) => lista.length > 0 && (
    <>
      <SectionLabel label={titulo} />
      {lista.map(item => (
        <TarjetaRecurrente
          key={item.plantilla.id}
          item={item}
          userId={userId}
          onAlternar={alternar}
          onCancelar={cancelar}
        />
      ))}
    </>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: c.bg }]} edges={relleno ? [] : ['top']}>
      <DetailHeader title={t('recurrentes.title')} onBack={() => router.back()} />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingTop: relleno }]}>
        {items.length === 0 ? (
          <EmptyState iconName="repeat-outline" title={t('recurrentes.empty_title')} body={t('recurrentes.empty_body')} />
        ) : (
          <>
            {seccion(t('recurrentes.section_personal'), items.filter(i => !i.grupo))}
            {seccion(t('recurrentes.section_groups'), items.filter(i => i.grupo))}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { flexGrow: 1, paddingBottom: Spacing[6] },
});

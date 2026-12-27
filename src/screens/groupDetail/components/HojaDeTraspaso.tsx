import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Radius } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { BottomSheet } from '@/src/components/Sheet';
import { avisarCierre, cierreParaTraspaso } from '@/src/services/grupoCerrado';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { cuotasEnEspera } from '@/src/services/recurrentesDelTraspaso';
import { estaBloqueado } from '@/src/algorithms/groupExpenseLimit';
import { syncedNow } from '@/src/utils/syncedClock';
import { useColors } from '@/src/skins/useSkin';
import { useUnaSolaVez } from '@/src/hooks/useUnaSolaVez';
import type { Group, User } from '@/src/types/models';

/**
 * Confirmación del traspaso (T-058): crea el grupo nuevo con los saldos
 * arrastrados y navega a él. T-223: salió de `app/groups/[id].tsx`.
 */
export function HojaDeTraspaso({
  visible, onClose, group, currentUser, cantidadGastos,
}: {
  visible: boolean;
  onClose: () => void;
  group: Group;
  currentUser: User | null;
  cantidadGastos: number;
}) {
  const { t } = useTranslation();
  const c = useColors();

  // Cada toque crearía otro grupo (EXP-4).
  const confirmar = useUnaSolaVez(() => {
    if (!group || !currentUser) return false;
    // El traspaso de otro puede llegar con la hoja abierta.
    const cierre = cierreParaTraspaso(group.id, currentUser.id);
    if (cierre) { onClose(); avisarCierre(cierre, t); return false; }
    const nuevo = traspasarGrupo(
      group,
      t('groups.carryover_description', { name: group.name }),
      currentUser.id,
    );
    onClose();
    router.replace(`/groups/${nuevo.id}` as any);
    return true;
  }, visible);

  // Sólo un grupo lleno las tiene frenadas: los demás ya las cargaron al abrir.
  const enEspera = visible && estaBloqueado(cantidadGastos) ? cuotasEnEspera(group, syncedNow()) : 0;

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <Text style={[Typography.h3, { color: c.text, marginBottom: 8 }]}>
        {t('groups.traspaso_confirm_title')}
      </Text>
      <Text style={[Typography.bodyM, { color: c.textSecondary, marginBottom: 20 }]}>
        {t('groups.traspaso_confirm_body', { count: cantidadGastos })}
      </Text>
      {enEspera > 0 && (
        <Text style={[Typography.bodyM, { color: c.textSecondary, marginBottom: 20 }]}>
          {t('groups.traspaso_cuotas_en_espera', { count: enEspera })}
        </Text>
      )}
      <Pressable
        testID="traspaso-confirmar-btn"
        onPress={confirmar}
        style={[styles.confirmBtn, { backgroundColor: c.brand.primary }]}
      >
        <Text style={{ color: c.textOnBrand, fontWeight: '700' }}>{t('groups.traspaso_confirm_action')}</Text>
      </Pressable>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  confirmBtn: { height: 50, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
});

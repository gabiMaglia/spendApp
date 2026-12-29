import { Alert } from 'react-native';
import { v4 as uuidv4 } from 'uuid';
import { useTranslation } from 'react-i18next';

import { hapticExito } from '@/src/utils/haptics';
import { useUnaSolaVez } from '@/src/hooks/useUnaSolaVez';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { rechazaAltas } from '@/src/services/grupoCerrado';
import { useUserStore } from '@/src/store/userStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { admiteUnMiembroMas, MAX_MIEMBROS } from '@/src/sync/nucleo/topes';
import { motivoDeExceso } from '@/src/services/topeDeRegistro';
import { announceGroupToContacts } from '@/src/sync/motor/relayEngine';
import { avisarSinComprobar } from '@/src/screens/contact/preguntarPorContacto';
import { conAlta } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import type { Group } from '@/src/types/models';

/**
 * Las dos formas de sumar a alguien desde la hoja «Agregar persona»: un
 * contacto con la app, o un nombre suelto para quien no la tiene.
 * T-223: salió de `app/groups/[id].tsx`.
 */
export function useAltaDeMiembro(
  group: Group | undefined, cerrarHoja: () => void, hojaAbierta: boolean,
) {
  const { t } = useTranslation();
  const ensureKey       = useGroupKeyStore(st => st.ensureKey);
  const updateGroup     = useGroupStore(s => s.updateGroup);
  const addOrUpdateUser = useUserStore(s => s.addOrUpdateUser);

  const yo = useAuthStore(s => s.currentUser?.id);
  // Se mira al escribir: el traspaso puede llegar con la hoja abierta (T-371).
  const cerrado = (groupId: string) => {
    const si = rechazaAltas(groupId, yo, t);
    if (si) cerrarHoja();
    return si;
  };

  function handleAddContact(userId: string) {
    if (!group || cerrado(group.id)) return;
    // T-150 ronda 2 (D4): un grupo nunca supera MAX_MIEMBROS por un camino
    // honesto de la UI.
    if (!admiteUnMiembroMas(group.memberIds)) {
      Alert.alert(t('group_detail.member_limit_title'), t('group_detail.member_limit_body', { max: MAX_MIEMBROS }));
      return;
    }
    const conAltaResult = conAlta(group, userId, syncedNow());
    // T-178 (6.4): mismo gate, defensa en profundidad además del tope de
    // arriba (que ya cubre `memberIds`; esto cubre bytes de cualquier otro
    // campo que el grupo traiga acumulado).
    const motivo = motivoDeExceso(conAltaResult);
    if (motivo) {
      Alert.alert(t('sync.record_too_big_title'), t(motivo));
      return;
    }
    hapticExito();
    updateGroup(group.id, { miembros: conAltaResult.miembros });
    ensureKey(group.id);
    void announceGroupToContacts(group.id);
    cerrarHoja();
    avisarSinComprobar(t, [userId]);
  }

  // La hoja conserva el nombre tipeado mientras se cierra: sin esto, un doble
  // toque crea dos personas.
  const handleAddMemberSinApp = useUnaSolaVez(sumarSinApp, hojaAbierta);

  /** Devuelve true si creó a la persona. */
  function sumarSinApp(rawName: string): boolean {
    const name = rawName.trim();
    if (!name || !group || cerrado(group.id)) return false;
    // T-150 ronda 2 (D4): mismo tope que handleAddContact, por este otro camino.
    if (!admiteUnMiembroMas(group.memberIds)) {
      Alert.alert(t('group_detail.member_limit_title'), t('group_detail.member_limit_body', { max: MAX_MIEMBROS }));
      return false;
    }

    const newUser = {
      id:           uuidv4(),
      name,
      email:        '',
      authProvider: 'google' as const,
      updatedAt:    syncedNow(),
      isDeleted:    false,
      createdAt:    Date.now(),
    };
    const conAltaResult = conAlta(group, newUser.id, syncedNow());
    const motivo = motivoDeExceso(conAltaResult);
    if (motivo) {
      Alert.alert(t('sync.record_too_big_title'), t(motivo));
      return false;
    }

    addOrUpdateUser(newUser);
    updateGroup(group.id, { miembros: conAltaResult.miembros });
    ensureKey(group.id);
    void announceGroupToContacts(group.id);
    hapticExito();
    cerrarHoja();
    Alert.alert(t('group_detail.member_added_title'), t('group_detail.without_app_warning'));
    return true;
  }

  return { handleAddContact, handleAddMemberSinApp };
}

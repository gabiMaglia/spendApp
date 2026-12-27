// Aparte de `cuentaDeLogin` porque lo usa el arranque, que no tiene que cargar
// los proveedores de login.
import { Alert } from 'react-native';
import type { TFunction } from 'i18next';

import { clearGuestAccount, declineGuestMerge, pendingGuestAccountId, useAuthStore } from '@/src/store/authStore';
import { mergeAccounts } from '@/src/store/accountLink';
import { rehidratarTrasFusion } from '@/src/store/session';
import { readJournal } from '@/src/store/deleteJournal';
import { almacenDegradado } from '@/src/utils/secureStorage';

/**
 * Una cuenta a medio borrar no recibe datos. Con `salio` el borrado local ya
 * terminó: si la persona vuelve a entrar, se cancela (`entroDeNuevo`).
 */
function seVaABorrar(accountId: string): boolean {
  const diario = readJournal(accountId);
  return !!diario && !diario.salio;
}

/**
 * Si este dispositivo tiene una cuenta invitada pendiente (T-101-bis), ofrece
 * fusionarla con la cuenta real recién resuelta — mismo mecanismo que T-042
 * (`mergeAccounts`), pero sin necesitar "probar" nada: pasar de invitado a una
 * cuenta real en el mismo aparato ya es la prueba.
 */
export function ofrecerFusionDeInvitado(t: TFunction, accountId: string, label: string) {
  const guestId = pendingGuestAccountId();
  if (!guestId || guestId === accountId) return;
  // Sin poder leer se fusionaría a medias y la oferta se daría por resuelta (T-372).
  if (almacenDegradado()) return;
  if (seVaABorrar(accountId)) return;

  Alert.alert(
    t('auth.guest_merge_title'),
    t('auth.guest_merge_body', { account: label }),
    [
      { text: t('auth.guest_merge_no'), style: 'cancel', onPress: declineGuestMerge },
      {
        text: t('auth.guest_merge_yes'),
        onPress: () => {
          // Con el aviso abierto el borrado pudo seguir y cerrar la sesión: la
          // oferta queda pendiente.
          if (useAuthStore.getState().currentUser?.id !== accountId || seVaABorrar(accountId)) return;
          mergeAccounts(guestId, accountId);
          clearGuestAccount();
          // T-253: el cartel no bloquea, la cuenta ya está hidratada (vacía).
          rehidratarTrasFusion(accountId);
        },
      },
    ],
  );
}

/** La misma oferta al arrancar: la app pudo cerrarse antes de que contestara. */
export function ofrecerFusionPendiente(t: TFunction) {
  const yo = useAuthStore.getState().currentUser;
  if (!yo || yo.authProvider === 'guest') return;
  ofrecerFusionDeInvitado(t, yo.id, yo.email || yo.name);
}

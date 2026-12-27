import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { esYo } from '@/src/store/identityAlias';
import type { User } from '@/src/types/models';

/**
 * Lista de contactos: usuarios activos, sin uno mismo. Mismo criterio que
 * usaba `useFriendsContacts` a mano — extraído acá (T-197) para que
 * `app/contact/add.tsx` (detectar altas mientras se muestra el QR) lo
 * comparta en vez de duplicarlo.
 *
 * Una cuenta borrada sigue en la lista (hay historial y saldos) con el nombre
 * en el idioma de quien mira, no el que escribió el teléfono que se borró.
 */
export function useContacts(): User[] {
  const { currentUser } = useAuthStore();
  const users = useUserStore(s => s.users);
  const { t } = useTranslation();

  return useMemo(
    () => users
      .filter(u => !u.isDeleted && !esYo(u.id))
      .map(u => (u.deletedAt ? { ...u, name: t('account_delete.anon_name') } : u)),
    // `currentUser` no aparece en el cuerpo pero la dependencia es REAL: `esYo`
    // lee la sesión activa, así que cambiar de cuenta tiene que recalcular esto.
    // El linter no puede ver esa dependencia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [users, currentUser, t],
  );
}

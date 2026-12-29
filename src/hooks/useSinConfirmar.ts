import { useMemo, useSyncExternalStore } from 'react';

import { useAuthStore } from '@/src/store/authStore';
import { contactosPorComprobar, fotoDeContactos } from '@/src/sync/contactos/contactPeers';
import { suscribirContactos } from '@/src/sync/contactos/oyentesDeContactos';

/** De estas personas, a cuáles les falta comprobación (T-207). Todas: que una no se resuelva no tapa a las demás. */
export function useSinConfirmar(uids: string[]): string[] {
  const yo = useAuthStore(s => s.currentUser?.id);
  const foto = useSyncExternalStore(suscribirContactos, fotoDeContactos, () => '');
  return useMemo(() => {
    const pendientes = contactosPorComprobar();
    return uids.filter(id => pendientes[id]);
    // `foto` y `yo` son lo que cambia por debajo de `contactosPorComprobar`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uids, foto, yo]);
}

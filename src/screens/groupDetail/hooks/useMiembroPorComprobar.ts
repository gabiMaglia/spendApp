import { useMemo, useSyncExternalStore } from 'react';

import { useAuthStore } from '@/src/store/authStore';
import { contactosPorComprobar, fotoDeContactos } from '@/src/sync/contactos/contactPeers';
import { suscribirContactos } from '@/src/sync/contactos/oyentesDeContactos';

/** El primer miembro al que le falta comprobación (T-207); resuelto ése, aparece el siguiente. */
export function useMiembroPorComprobar(uids: string[]): string | null {
  const yo = useAuthStore(s => s.currentUser?.id);
  const foto = useSyncExternalStore(suscribirContactos, fotoDeContactos, () => '');
  return useMemo(() => {
    const pendientes = contactosPorComprobar();
    return uids.find(id => pendientes[id]) ?? null;
    // `foto` y `yo` son lo que cambia por debajo de `contactosPorComprobar`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uids, foto, yo]);
}

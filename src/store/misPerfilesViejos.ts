/**
 * Los grupos me siguen nombrando por el id con el que entré (T-337), así que
 * los demás leen ese perfil, no el de mi cuenta. Ellos no saben que somos la
 * misma persona; este teléfono sí, y le pone mi nombre (T-338).
 *
 * Sólo el nombre: de un perfil que no es el activo la foto no viaja.
 */
import { useAuthStore } from './authStore';
import { useUserStore } from './userStore';
import { useGroupStore } from './groupStore';
import { esYo } from './identityAlias';
import { schedulePublish } from './publicarGrupo';
import { FALLBACK_USER_NAME } from '@/src/utils/mergeProviderUser';
import { syncedNow } from '@/src/utils/syncedClock';
import type { User } from '@/src/types/models';

/**
 * `delBuzon` son perfiles que acaban de llegar: si quien me admitió creó el mío
 * con el nombre viejo, su registro es más nuevo y hay que volver a sellarlo.
 */
export function ponerNombreAMisPerfilesViejos(delBuzon: readonly User[] = []): void {
  const yo = useAuthStore.getState().currentUser;
  if (!yo || yo.deletedAt || yo.name === FALLBACK_USER_NAME) return;

  for (const perfil of useUserStore.getState().users) {
    if (perfil.id === yo.id || !esYo(perfil.id) || perfil.deletedAt) continue;
    const llegoOtroNombre = delBuzon.some(u =>
      u.id === perfil.id && u.name !== yo.name && u.updatedAt >= perfil.updatedAt);
    if (perfil.name === yo.name && !llegoOtroNombre) continue;

    useUserStore.getState().addOrUpdateUser({ ...perfil, name: yo.name, updatedAt: syncedNow() });
    for (const g of useGroupStore.getState().groups) {
      if (g.memberIds.includes(perfil.id)) schedulePublish(g.id);
    }
  }
}

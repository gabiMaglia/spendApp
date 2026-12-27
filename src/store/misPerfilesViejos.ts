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
import { TOLERANCIA_RELOJ_MS } from './relojDelMerge';
import { FALLBACK_USER_NAME } from '@/src/utils/mergeProviderUser';
import { syncedNow } from '@/src/utils/syncedClock';
import es from '@/src/i18n/locales/es.json';
import en from '@/src/i18n/locales/en.json';
import pt from '@/src/i18n/locales/pt.json';
import type { User } from '@/src/types/models';

/** En los tres idiomas: el perfil viejo lo pudo haber creado otro teléfono. */
const DE_RELLENO = new Set([
  FALLBACK_USER_NAME, es.auth.guest_name, en.auth.guest_name, pt.auth.guest_name,
]);

/**
 * Sin `renombre` sólo se tapa un nombre de relleno: dos aparatos de la misma
 * cuenta pueden llamarse distinto y se pisarían sin fin.
 *
 * `delBuzon` son perfiles que acaban de llegar: si quien me admitió creó el mío
 * como invitado, su registro es más nuevo y hay que volver a sellarlo. Una baja
 * ajena no se adopta (los perfiles van sin firma), pero tampoco se pisa.
 */
export function ponerNombreAMisPerfilesViejos(
  { delBuzon = [], renombre = false }: { delBuzon?: readonly User[]; renombre?: boolean } = {},
): void {
  const yo = useAuthStore.getState().currentUser;
  if (!yo || yo.deletedAt || DE_RELLENO.has(yo.name)) return;

  const ahora = syncedNow();
  for (const perfil of useUserStore.getState().users) {
    if (perfil.id === yo.id || !esYo(perfil.id) || perfil.deletedAt) continue;

    const llegados = delBuzon.filter(u => u.id === perfil.id);
    if (llegados.some(u => u.deletedAt)) continue;
    // Un `updatedAt` imposible ya lo descarta el merge de los demás (T-137).
    const rellenoMasNuevo = llegados.filter(u =>
      DE_RELLENO.has(u.name) && u.updatedAt >= perfil.updatedAt && u.updatedAt <= ahora + TOLERANCIA_RELOJ_MS);
    const hayQuePisar = renombre
      ? perfil.name !== yo.name
      : DE_RELLENO.has(perfil.name) || rellenoMasNuevo.length > 0;
    if (!hayQuePisar) continue;

    const updatedAt = Math.max(ahora, ...rellenoMasNuevo.map(u => u.updatedAt + 1));
    useUserStore.getState().addOrUpdateUser({ ...perfil, name: yo.name, updatedAt });
    for (const g of useGroupStore.getState().groups) {
      if (g.memberIds.includes(perfil.id)) schedulePublish(g.id);
    }
  }
}

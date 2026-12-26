import { sucesorPresente } from '@/src/algorithms/traspaso';
import { anotarSucesorVisto, useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import { mismaPersona } from '@/src/store/identityAlias';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { readScoped, writeScoped } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';

const storage = createSecureStorage('groups');
const KEY = 'traspasos_republicados_v1';

/**
 * **El archivado de un traspaso lo hace cada teléfono** (T-311): no viaja por
 * sync. Sólo cuando el grupo nuevo ya está acá; lo que el viejo tenga y no se
 * haya trasladado lo suma `libroDeDeudas` al nuevo. Idempotente.
 */
export function archivarTraspasados(me: string): void {
  const { groups } = useGroupStore.getState();
  for (const viejo of groups) {
    if (sucesorPresente(viejo, groups, me)) {
      useArchiveStore.getState().setArchived(viejo.id, true, 'limit');
      anotarSucesorVisto(viejo.id, viejo.supersededByGroupId!);
    }
  }
}

/**
 * Hasta la 1.0.9 el traspaso no publicaba el grupo viejo, así que la marca
 * `supersededByGroupId` podía no haber salido nunca. La publica, en silencio y
 * una sola vez, el teléfono que traspasó: el único que ya tenía el viejo
 * archivado por `limit`. Tiene que correr ANTES de `archivarTraspasados`.
 */
export function republicarMarcasDeTraspaso(me: string): void {
  if (readScoped(storage, KEY)) return;
  writeScoped(storage, KEY, '1');

  for (const g of useGroupStore.getState().groups) {
    if (!g.supersededByGroupId || g.isDeleted || !g.memberIds.some(m => mismaPersona(m, me))) continue;
    if (useArchiveStore.getState().archiveReason(g.id) !== 'limit') continue;
    if (!useGroupKeyStore.getState().getKey(g.id)) continue;
    schedulePublish(g.id, undefined, { silenciosa: true });
  }
}

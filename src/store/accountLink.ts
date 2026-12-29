/**
 * Fusión de dos cuentas que resultan ser la misma persona, y purga de la
 * absorbida. Este archivo es la puerta: el detalle vive en `./fusion/`, y los
 * demás importan desde acá.
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { mergeAccountData, type MergeReport, type StoreAFusionar } from './mergeAccountData';
import { syncedNow } from '@/src/utils/syncedClock';
import { flushScopedWrites } from './userScope';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import { destinoDe, type Entrega } from './entregasStore';
// Cargar `ranuras` registra TODAS: la purga y los guards dependen de eso.
import {
  MERGEABLE_STORES, DATA_KEY, kVistos, kPublicacionPendiente, kSalidaPendiente, kAnuncioPendiente, kUsedJoins, kEntregas,
} from './fusion/ranuras';
import { mergeAlias, mergePendingDrain, mergeArchived, mergeBloqueos, mergeNotices } from './fusion/listas';
import {
  mergeInviteList, viveDeGrupo, mergeInvites, mergePendingJoins, mergeContactInvites, mergePendingContactClaims,
} from './fusion/invitaciones';
import { mergeSettings, mergeGroupKeys, mergeContactPeers, mergePersonal, mergeProfiles, mergeLlegadas } from './fusion/registros';
import { recordMerge } from './fusion/purga';

export {
  RANURAS_FUSION, MERGEABLE_STORES, ALIAS_BASE, ALIAS_ENLAZADOS_BASE, PENDIENTE_DRENAJE_BASE,
  PUBLICACION_PENDIENTE_BASE, SALIDA_PENDIENTE_BASE, ANUNCIO_PENDIENTE_BASE,
  LLEGADAS_BASE,
} from './fusion/ranuras';
export { MERGE_GRACE_DAYS, cuentasFusionadas, olvidarFusionesDe, barrerScope, purgeMergedScopes } from './fusion/purga';
export { COBERTURA_FUSION, EXCLUIDOS_FUSION } from './fusion/cobertura';

/**
 * Fusiona TODOS los datos de `fromAccountId` dentro de `toAccountId`.
 * Cada store se fusiona con SU regla — la misma función que usa al
 * sincronizar, no un LWW genérico (T-149) — y no borra el origen.
 */
export function mergeAccounts(fromAccountId: string, toAccountId: string): MergeReport {
  // T-156 (bloqueante QA): esta función y todo lo que llama de acá para
  // abajo (`mergeAccountData`, `mergePersonal`, `mergeNotices`, ninguna
  // exportada aparte de ésta) leen MMKV crudo con `storage.getString`. Una
  // escritura reciente todavía en el debounce de `writeScopedLazy` no está en
  // disco — sin vaciarla ACÁ, antes de leer nada, un link que ocurre a menos
  // de 300ms de un `addExpense`/`addEntry` la deja invisible en la cuenta
  // destino.
  flushScopedWrites();

  const now = syncedNow();
  const stores: StoreAFusionar[] = MERGEABLE_STORES.map(
    ([name, regla]) => [createSecureStorage(name), DATA_KEY, regla],
  );
  const report = mergeAccountData(stores, fromAccountId, toAccountId, now);
  mergePersonal(fromAccountId, toAccountId, report, now);
  mergeGroupKeys(fromAccountId, toAccountId);
  mergeArchived(fromAccountId, toAccountId);
  mergePendingDrain(fromAccountId, toAccountId, kVistos, 'groups'); // T-335
  mergeBloqueos(fromAccountId, toAccountId);
  mergeNotices(fromAccountId, toAccountId);
  mergeProfiles(fromAccountId, toAccountId);
  mergeSettings(fromAccountId, toAccountId);
  mergeContactPeers(fromAccountId, toAccountId);
  mergeAlias(fromAccountId, toAccountId);
  mergePendingDrain(fromAccountId, toAccountId);
  mergePendingDrain(fromAccountId, toAccountId, kPublicacionPendiente); // T-252
  mergePendingDrain(fromAccountId, toAccountId, kSalidaPendiente); // T-252
  mergePendingDrain(fromAccountId, toAccountId, kAnuncioPendiente); // T-393
  mergeInvites(fromAccountId, toAccountId);
  mergePendingJoins(fromAccountId, toAccountId);
  mergeInviteList<GroupInvite>(kUsedJoins, fromAccountId, toAccountId, viveDeGrupo);
  mergeInviteList<Entrega>(kEntregas, fromAccountId, toAccountId, () => true, destinoDe); // T-356: no vencen
  mergeContactInvites(fromAccountId, toAccountId);
  mergePendingContactClaims(fromAccountId, toAccountId);
  // T-407: al final; repetir una fusión cortada no puede reanotar lo ya avisado.
  mergeLlegadas(fromAccountId, toAccountId);
  recordMerge(fromAccountId);
  return report;
}

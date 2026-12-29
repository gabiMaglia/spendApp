import { createSecureStorage } from '@/src/utils/secureStorage';
import { syncedNow } from '@/src/utils/syncedClock';
import type { GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import type { ContactInvite } from '@/src/sync/contactos/contactInvite';
import { kContactInvites, kContactPending, kInvites, kPending } from './ranuras';

/**
 * Invitaciones y joins pendientes de la cuenta absorbida (T-098 · SEC L-4,
 * ronda 2). Excluirlas de la fusión dejaba huérfano cualquier ingreso en
 * curso: el reclamo de una invitación que emitió `fromAccountId` deja de poder
 * abrirse (nadie vuelve a leer `invites_v1` bajo ese scope), y un join que
 * aceptó pero todavía no completó nunca termina.
 *
 * Unión por `token` (id natural de una invitación) — el destino gana si el
 * mismo token está en los dos lados, que en la práctica no debería pasar
 * salvo coincidencia. Las vencidas se descartan de los dos lados, igual que
 * hace `identityStore.ts` al guardar: no tiene sentido heredar una invitación
 * muerta.
 *
 * `idDe` es para las listas donde un token se repite (T-420).
 */
export function mergeInviteList<T extends { token: string; expiresAt: number }>(
  key: (uid: string) => string, fromAccountId: string, toAccountId: string,
  vive: (i: T) => boolean = i => i.expiresAt > Date.now(),
  idDe: (i: T) => string = i => i.token,
): void {
  if (fromAccountId === toAccountId) return;
  const storage = createSecureStorage('groupkeys');

  const leer = (uid: string): T[] => {
    const raw = storage.getString(key(uid));
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v)
        ? (v as T[]).filter(i => i && typeof i.token === 'string' && vive(i))
        : [];
    } catch {
      return [];
    }
  };

  const origen = leer(fromAccountId);
  if (origen.length === 0) return;
  const porId = new Map(leer(toAccountId).map(i => [idDe(i), i]));
  for (const inv of origen) if (!porId.has(idDe(inv))) porId.set(idDe(inv), inv);
  storage.set(key(toAccountId), JSON.stringify([...porId.values()]));
}

/** Las de grupo van selladas con la hora corregida. */
export const viveDeGrupo = (i: { expiresAt: number }) => i.expiresAt > syncedNow();

export function mergeInvites(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<GroupInvite>(kInvites, fromAccountId, toAccountId, viveDeGrupo);
}

export function mergePendingJoins(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<GroupInvite>(kPending, fromAccountId, toAccountId, viveDeGrupo);
}

export function mergeContactInvites(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<ContactInvite>(kContactInvites, fromAccountId, toAccountId);
}

export function mergePendingContactClaims(fromAccountId: string, toAccountId: string): void {
  mergeInviteList<ContactInvite>(kContactPending, fromAccountId, toAccountId);
}

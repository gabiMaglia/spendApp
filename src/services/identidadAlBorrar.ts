/**
 * Cuándo se destruye la identidad del aparato al borrar una cuenta (salió de
 * `deleteAccount.ts` por el tope de líneas).
 */
import { useAuthStore } from '@/src/store/authStore';
import { readJournals, writeJournal, type DeleteJournal } from '@/src/store/deleteJournal';

/**
 * Una sola condición para los dos caminos. El `ultimaCuenta` del diario es de
 * cuando se empezó a borrar: desde entonces pudo entrar otra cuenta o un
 * invitado (que no figura en el índice) con la misma identidad. Ante la duda,
 * no se destruye.
 */
export function puedeDestruirIdentidad(diario: DeleteJournal): boolean {
  if (!diario.ultimaCuenta || diario.pendientes.length > 0) return false;
  if (!esLaUltimaCuenta(diario.accountId) || hayOtraSesion(diario.accountId)) return false;
  // A otra cuenta borrada le faltan sobres que sólo la prenda puede levantar:
  // la destruye ella cuando termine.
  const faltan = readJournals().filter(j => j.accountId !== diario.accountId && j.pendientes.length > 0);
  for (const otra of faltan) writeJournal({ ...otra, ultimaCuenta: true });
  return faltan.length === 0;
}

function hayOtraSesion(accountId: string): boolean {
  const u = useAuthStore.getState().currentUser;
  return !!u && u.id !== accountId;
}

/** Las identidades enlazadas se borran con ella: no cuentan como otra cuenta. */
export function esLaUltimaCuenta(accountId: string, enlazadas: readonly string[] = []): boolean {
  try {
    const { known } = useAuthStore.getState().identitySnapshot();
    return known.every(a => a.accountId === accountId || enlazadas.includes(a.accountId));
  } catch {
    // Ante la duda, NO es la última: conservar la prenda de más es basura;
    // destruirla de menos es irreversible.
    return false;
  }
}

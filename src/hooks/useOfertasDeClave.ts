import { useMemo, useSyncExternalStore } from 'react';
import { conflictoForzado, ofertasDe, suscribirOfertas } from '@/src/sync/invitaciones/groupKeyOffers';

/** Quiénes ofrecen clave HOY para el grupo; con la hoja abierta pueden sumarse (T-375). */
export function useRemitentesConOferta(groupId: string | null): string[] {
  // Como texto: un array nuevo en cada lectura repintaría sin fin.
  const firma = useSyncExternalStore(
    suscribirOfertas,
    () => (groupId ? JSON.stringify(ofertasDe(groupId).map(o => o.fromUserId)) : '[]'),
    () => '[]', // en servidor no hay almacén que leer
  );
  return useMemo(() => JSON.parse(firma) as string[], [firma]);
}

export function useConflictoForzado(groupId: string): boolean {
  return useSyncExternalStore(suscribirOfertas, () => conflictoForzado(groupId), () => false);
}

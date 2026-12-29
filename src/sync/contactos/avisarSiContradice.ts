import { useUserStore } from '@/src/store/userStore';
import { announceContactoCambio } from '@/src/services/notifications';
import { chocan } from './candidatas';
import { getPeer, type Candidata } from './contactPeers';

/**
 * T-207 (PO 2026-12-29): llegó una tarjeta COMPROBADA con otras claves que las
 * del contacto en el que ya se confiaba. O cambió de teléfono, o el guardado
 * nunca fue suyo: desde acá no se distingue, así que se avisa y decide el QR.
 *
 * Va después de guardar. No toca las claves ni lo que se entrega: frenarlo dejaría
 * sin grupos nuevos a quien tiene dos teléfonos.
 */
export function avisarSiContradice(userId: string, nombre: string, tarjeta: Omit<Candidata, 'secret'>): void {
  const guardado = getPeer(userId);
  if (tarjeta.porComprobar || !guardado || guardado.porComprobar || !chocan(guardado, tarjeta)) return;
  void announceContactoCambio(
    userId, useUserStore.getState().getUserById(userId)?.name ?? nombre,
    `${tarjeta.identityPublicKey}|${tarjeta.wrapPublicKey}`,
  );
}

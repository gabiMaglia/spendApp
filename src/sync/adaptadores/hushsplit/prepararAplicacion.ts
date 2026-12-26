import { pasosDeVerificacion, type SyncDelta } from './applyDelta';
import { cederHilo } from '@/src/sync/nucleo/cederHilo';

/** Curvas seguidas antes de ceder: a ~18 ms cada una, menos de 40 ms de hilo. */
export const VERIFICACIONES_POR_LOTE = 2;

/**
 * T-320: verifica ANTES de aplicar, cediendo el hilo entre lotes. La aplicación
 * sigue siendo un solo bloque síncrono (nada queda a medias) y encuentra las
 * firmas ya pagadas. La cuenta de curvas se arrastra entre rebanadas.
 *
 * `vigente` se consulta al volver de cada cesión: si la sesión o la clave
 * cambiaron, se corta. Quien aplica tiene que volver a preguntarlo.
 */
export function crearPreparador(vigente: () => boolean) {
  let pagadas = 0;
  return async (delta: SyncDelta): Promise<void> => {
    try {
      for (const paso of pasosDeVerificacion(delta)) {
        if (!paso()) continue;
        if (++pagadas < VERIFICACIONES_POR_LOTE) continue;
        pagadas = 0;
        await cederHilo();
        if (!vigente()) return;
      }
    } catch {
      // Adelantar trabajo nunca puede frenar un merge: applyDelta mide igual.
    }
  };
}

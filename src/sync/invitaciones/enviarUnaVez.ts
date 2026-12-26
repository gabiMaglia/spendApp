import { withTimeout } from '@/src/utils/withTimeout';

/** Un envío colgado no puede frenar la cadena de arranque ni retener el candado. */
const ENVIO_TIMEOUT_MS = 8_000;

const enVuelo = new Map<string, Promise<boolean>>();

/**
 * El toque de «Unirme», el arranque y el poll pueden coincidir sobre el mismo
 * pedido (T-316): comparten un único envío para no duplicarlo en el buzón.
 */
export function enviarUnaVez(clave: string, enviar: () => Promise<boolean>): Promise<boolean> {
  const previo = enVuelo.get(clave);
  if (previo) return previo;
  const promesa = withTimeout(enviar(), ENVIO_TIMEOUT_MS, false).finally(() => { enVuelo.delete(clave); });
  enVuelo.set(clave, promesa);
  return promesa;
}

/** Tras el freno de cuota, el reintento automático saltea vueltas (la cuota es por minuto). */
const PAUSA_POR_RITMO_MS = 2 * 60_000;
let pausadoHasta = 0;

export function anotarFrenoPorRitmo(): void {
  pausadoHasta = Date.now() + PAUSA_POR_RITMO_MS;
}

export function enPausaPorRitmo(): boolean {
  return Date.now() < pausadoHasta;
}

/** Sólo tests. */
export function olvidarPausaPorRitmo(): void {
  pausadoHasta = 0;
}

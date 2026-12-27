import { recordError } from '@/src/services/errorLog';

/**
 * **Presupuesto de reintentos para una rebanada que no se pudo aplicar**
 * (T-146, TEC-01).
 *
 * Hasta acá `drainGroup` hacía `catch { skipped++ }` y el cursor avanzaba
 * igual: una rebanada que tiraba en `applyDelta` no volvía a pedirse hasta que
 * su emisor la republicara (cambio, o renovación a 20 días). Pérdida de datos
 * sin un solo rastro.
 *
 * Lo contrario —no avanzar nunca— sería peor: una rebanada rota de forma
 * determinista trabaría el grupo para siempre, y todo lo posterior a ella
 * dejaría de entrar. De ahí el presupuesto: se vuelve a intentar hasta
 * `DRAIN_MAX_REINTENTOS` veces (una por drenaje), y después se deja atrás
 * **con una entrada en el diagnóstico por cada intento**, que es lo que el
 * PO puede exportar cuando alguien dice «me falta un gasto».
 *
 * Esta cuenta es la de la sesión. La que sobrevive a cerrar la app, para que
 * una rebanada rota no trabe el grupo de quien abre y cierra, está en
 * `motor/fallosPersistidos.ts` (T-404).
 */

export const DRAIN_MAX_REINTENTOS = 3;

const intentos = new Map<string, number>();

const clave = (topic: string, seq: number) => `${topic}\u0000${seq}`;

function marcos({ message, stack = '' }: Error): string {
  const sinMensaje = message ? stack.split(message).join('') : stack;
  return sinMensaje.split('\n').filter(l => /^\s+at /.test(l)).join('\n');
}

/** Un motivo propio, sin datos del registro, para que se lea en el diagnóstico. */
export const motivo = (name: string): Error => Object.assign(new Error(), { name });

export function registrarFalloDeAplicacion(topic: string, seq: number, error: unknown): number {
  const n = (intentos.get(clave(topic, seq)) ?? 0) + 1;
  intentos.set(clave(topic, seq), n);

  // El mensaje puede citar valores del registro: viaja sólo el tipo, y del
  // stack sólo los marcos (su primera línea repite el mensaje).
  const nombre = error instanceof Error ? error.name : typeof error;
  const stack = error instanceof Error ? marcos(error) : undefined;
  recordError({
    // Sólo un prefijo del topic: entero identifica el grupo ante quien lea el log.
    message: `sync.apply_failed topic=${topic.slice(0, 8)} seq=${seq} intento=${n}: ${nombre}`,
    stack,
    fatal: false,
    screen: 'sync',
  });
  return n;
}

export function agotoReintentos(topic: string, seq: number): boolean {
  return (intentos.get(clave(topic, seq)) ?? 0) >= DRAIN_MAX_REINTENTOS;
}

/** Tests, logout, wipe. */
export function olvidarFallosDeAplicacion(): void {
  intentos.clear();
}

import { withTimeout } from '@/src/utils/withTimeout';

/** Presupuesto de la baja: la cola de sesión espera por ella, así que no puede colgarse. */
export const TOPE_BAJA_MS = 6_000;

/**
 * Da de baja el push en la cola de la sesión del buzón (T-299, ADR-018).
 *
 * Con el SQL 015 `unregister_push` ya no exige sesión; un servidor sin 015 la
 * rechaza, así que igual corre ANTES de que el logout la cierre. `reabrirSesionAnonima` y `signOutOfDirectory` (que dispara
 * `authStore.signOut`) usan esa misma cola FIFO: encolar ésta ACÁ, antes de
 * ellas y en el mismo tick, es lo que garantiza el orden.
 *
 * Perezoso: `authStore` la llama, y el cableado de push importa `authStore`.
 */
export function bajarPushEnLaColaDeSesion(): Promise<void> {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { encolarOperacionDeSesion } =
    require('@/src/sync/sesion/relaySessionStorage') as typeof import('@/src/sync/sesion/relaySessionStorage');
  const { darDeBajaPush } = require('./iniciarPush') as typeof import('./iniciarPush');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return encolarOperacionDeSesion(() => withTimeout(darDeBajaPush(), TOPE_BAJA_MS, undefined))
    .then(() => undefined, () => undefined);
}

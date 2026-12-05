import { cargarNotificaciones } from '@/src/services/nativoNotificaciones';
import { esPush } from './esPush';
import { asegurarCanalAndroid } from './canalAndroid';

/**
 * Puente a expo-notifications para el push (T-299). Nada acá lanza: sin módulo
 * nativo (Expo Go), sin permiso o sin `google-services.json` en Android la
 * app sigue igual, sólo que sin push.
 */

/** El permiso tal cual está. NO lo pide: pedirlo es decisión de producto (ver `ensurePermission`). */
export async function permisoConcedido(): Promise<boolean> {
  const N = cargarNotificaciones();
  if (!N) return false;
  try { return (await N.getPermissionsAsync()).granted; } catch { return false; }
}

/**
 * Token de Expo de este aparato. El `projectId` lo toma la librería de
 * `extra.eas.projectId` (app.json). En Android sin Firebase configurado
 * (T-300) esto rechaza: se traduce a `null`, sin ruido.
 */
export async function tokenExpo(): Promise<string | null> {
  const N = cargarNotificaciones();
  if (!N) return null;
  try {
    await asegurarCanalAndroid();
    const { data } = await N.getExpoPushTokenAsync();
    return /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$/.test(data) ? data : null;
  } catch {
    return null;
  }
}

/** El token del aparato rotó (reinstalación, restauración). Devuelve la baja. */
export function alCambiarToken(cb: () => void): () => void {
  const N = cargarNotificaciones();
  if (!N) return () => {};
  try {
    const sub = N.addPushTokenListener(cb);
    return () => { try { sub.remove(); } catch { /* ya soltada */ } };
  } catch {
    return () => {};
  }
}

/**
 * Saca de la bandeja los avisos que llegaron por push: «hay novedades» ya no
 * dice nada una vez que la app abrió y sincronizó. Los avisos locales (con el
 * detalle de qué pasó) se dejan.
 */
export async function limpiarPushMostradas(): Promise<void> {
  const N = cargarNotificaciones();
  if (!N) return;
  try {
    const mostradas = await N.getPresentedNotificationsAsync();
    for (const n of mostradas) {
      if (esPush(n)) await N.dismissNotificationAsync(n.request.identifier);
    }
  } catch { /* best effort */ }
}

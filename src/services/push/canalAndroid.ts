import { Platform } from 'react-native';
import i18n from '@/src/i18n';
import { cargarNotificaciones } from '@/src/services/nativoNotificaciones';

/**
 * Canal de Android de los avisos de novedades (T-300). El id es estable: Android no
 * deja cambiar la importancia de un canal ya creado, así que renombrarlo o
 * reusar otro id deja a los usuarios con el valor viejo.
 * Tiene que coincidir con `defaultChannel` de app.json y con el `channelId` que
 * manda la Edge Function (supabase/functions/_shared/pushLogic.ts).
 */
export const CANAL_PUSH_ID = 'novedades';

/** Se crea antes de pedir el token: el primer push puede llegar con la app cerrada. */
export async function asegurarCanalAndroid(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const N = cargarNotificaciones();
  if (!N) return;
  try {
    await N.setNotificationChannelAsync(CANAL_PUSH_ID, {
      name: i18n.t('notifications.channel_name'),
      importance: N.AndroidImportance.HIGH,
    });
  } catch { /* sin canal el sistema usa el suyo: el aviso llega igual */ }
}

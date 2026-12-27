/**
 * El aviso de que el borrado no empezó porque no se pudo leer el almacenamiento.
 * La segunda vez suma dónde pedirlo por la web: si la falla es permanente, desde
 * la app no hay otra salida (T-374).
 */
import { LEGAL_DISPONIBLE } from '@/src/constants/legal';
import { createStorage } from '@/src/utils/createStorage';

/** Sin cifrar y del aparato: tiene que sobrevivir a que se cierre la app. */
const storage = createStorage('settings');
const KEY = 'borrado_sin_almacen';

export function textoSinAlmacen(t: (k: string) => string, esInvitado: boolean): string {
  const otraVez = storage.getBoolean(KEY) === true;
  storage.set(KEY, true);
  const base = t('account_delete.sin_almacen');
  // La página pide escribir desde el mail de Google o Apple: a un invitado no le sirve.
  if (!otraVez || esInvitado || !LEGAL_DISPONIBLE) return base;
  return `${base}\n\n${t('account_delete.sin_almacen_web')}`;
}

export function olvidarSinAlmacen(): void {
  storage.delete(KEY);
}

import { getRelayClient } from '@/src/sync/adaptadores/supabase/relayClient';
import { leerDuenoDeSesion } from '@/src/sync/sesion/relaySessionStorage';
import { useAuthStore } from '@/src/store/authStore';
import type { DeleteJournal } from '@/src/store/deleteJournal';

/**
 * T-314: el borrado se reanuda más tarde, cuando en el teléfono puede haber
 * otra sesión. `delete_my_account` borra a quien esté en la sesión, así que
 * antes de purgar, publicar o borrar hay que probar que es la de quien lo pidió.
 */

type UsuarioDeSesion = { id: string; is_anonymous?: boolean; user_metadata?: { app_id?: unknown } };

async function leerSesion(): Promise<UsuarioDeSesion | null | 'desconocida' | 'sin_relay'> {
  const supabase = getRelayClient();
  if (!supabase) return 'sin_relay';
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return 'desconocida';
    return (data.session?.user as UsuarioDeSesion | undefined) ?? null;
  } catch {
    return 'desconocida';
  }
}

/** Cuenta: el marcador que dejó su login. Invitado: el `app_id` de su alta (T-238). */
function probada(u: UsuarioDeSesion, accountId: string): boolean {
  if (u.is_anonymous) return u.user_metadata?.app_id === accountId;
  const marcador = leerDuenoDeSesion();
  return marcador?.cuenta === accountId && marcador.sesion === u.id;
}

/** Al empezar, con la persona adentro: el uid a anotar en el diario. */
export async function uidDeQuienBorra(accountId: string): Promise<string | undefined> {
  const u = await leerSesion();
  if (!u || typeof u === 'string') return undefined;
  if (probada(u, accountId)) return u.id;
  // Las anónimas anteriores a T-238 no tienen app_id; hay una por instalación
  // y se renueva en cada cambio de cuenta, así que la activa es la suya.
  const invitado = useAuthStore.getState().currentUser?.authProvider === 'guest';
  return u.is_anonymous && invitado && !u.user_metadata?.app_id ? u.id : undefined;
}

export type Duenio = 'propia' | 'ajena' | 'desconocida';

export async function duenioDeLaSesion(diario: DeleteJournal): Promise<Duenio> {
  const actual = useAuthStore.getState().currentUser;
  if (actual && (actual.id !== diario.accountId || diario.salio)) return 'ajena';
  const u = await leerSesion();
  if (u === 'sin_relay') return 'propia';   // no hay servidor que tocar
  if (u === 'desconocida') return 'desconocida';
  if (!u) return 'ajena';
  if (diario.uidServidor) return u.id === diario.uidServidor ? 'propia' : 'ajena';
  return probada(u, diario.accountId) ? 'propia' : 'ajena';
}

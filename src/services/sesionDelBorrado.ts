import { getRelayClient } from '@/src/sync/adaptadores/supabase/relayClient';
import { leerDuenoDeSesion, usuarioGuardado } from '@/src/sync/sesion/relaySessionStorage';
import { withTimeout } from '@/src/utils/withTimeout';
import { useAuthStore } from '@/src/store/authStore';
import type { DeleteJournal } from '@/src/store/deleteJournal';

/**
 * T-314: el borrado se reanuda más tarde, cuando en el teléfono puede haber
 * otra sesión. `delete_my_account` borra a quien esté en la sesión, así que
 * antes de purgar, publicar o borrar hay que probar que es la de quien lo pidió.
 */

type UsuarioDeSesion = { id: string; is_anonymous?: boolean; user_metadata?: { app_id?: unknown } };

/** La pantalla de borrar espera esto: sin señal no puede quedarse 25 s. */
const ESPERA_SESION_MS = 3_000;

async function leerSesion(): Promise<UsuarioDeSesion | null | 'desconocida' | 'sin_relay'> {
  const supabase = getRelayClient();
  if (!supabase) return 'sin_relay';
  try {
    const respuesta = await withTimeout(supabase.auth.getSession(), ESPERA_SESION_MS, null);
    if (!respuesta) return 'desconocida';
    const { data, error } = respuesta;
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

/** Las anónimas anteriores a T-238 no tienen app_id; hay una por instalación
 *  y se renueva en cada cambio de cuenta, así que la activa es la del invitado
 *  que está adentro. */
function uidSiEsSuya(u: UsuarioDeSesion, accountId: string, invitado: boolean): string | undefined {
  if (probada(u, accountId)) return u.id;
  return u.is_anonymous && invitado && !u.user_metadata?.app_id ? u.id : undefined;
}

const esInvitado = () => useAuthStore.getState().currentUser?.authProvider === 'guest';

/** Sin red: de la sesión persistida, para anotarlo ya en el diario. */
export function uidGuardado(accountId: string): string | undefined {
  const u = usuarioGuardado();
  return u ? uidSiEsSuya(u, accountId, esInvitado()) : undefined;
}

/** Si no había nada guardado, se le pregunta al cliente. */
export async function uidDeQuienBorra(accountId: string): Promise<string | undefined> {
  const invitado = esInvitado();   // antes de esperar: después puede no haber nadie
  const u = await leerSesion();
  if (!u || typeof u === 'string') return undefined;
  return uidSiEsSuya(u, accountId, invitado);
}

/**
 * ¿La cuenta que se estaba borrando volvió a entrar? El mismo Google o Apple da
 * el mismo id (T-188a). Con `salio` es seguro. Sin él (diario de 1.0.9, o
 * cortado antes de salir) lo dice el perfil: el del borrado está anonimizado
 * (`deletedAt`), uno recién abierto no. Ante la duda, volvió a entrar.
 */
export function entroDeNuevo(diario: DeleteJournal): boolean {
  const u = useAuthStore.getState().currentUser;
  if (u?.id !== diario.accountId) return false;
  return !!diario.salio || (diario.preparado !== false && !u.deletedAt);
}

export type Duenio = 'propia' | 'ajena' | 'desconocida';

export async function duenioDeLaSesion(diario: DeleteJournal): Promise<Duenio> {
  const noEsQuienBorra = () => {
    const actual = useAuthStore.getState().currentUser;
    return !!actual && (actual.id !== diario.accountId || entroDeNuevo(diario));
  };
  if (noEsQuienBorra()) return 'ajena';
  const u = await leerSesion();
  if (noEsQuienBorra()) return 'ajena';     // pudo entrar mientras se esperaba
  if (u === 'sin_relay') return 'propia';   // no hay servidor que tocar
  if (u === 'desconocida') return 'desconocida';
  if (!u) return 'ajena';
  if (diario.uidServidor) return u.id === diario.uidServidor ? 'propia' : 'ajena';
  return probada(u, diario.accountId) ? 'propia' : 'ajena';
}

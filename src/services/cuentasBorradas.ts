/**
 * Las cuentas borradas desde este teléfono mientras queda otra (T-352). La
 * prenda del buzón es del aparato: al borrar la segunda, su purga se lleva el
 * último aviso de la primera, y el suyo lo tiene que repetir.
 *
 * Se guarda un digest del id, no el id, y sólo lo que vive el buzón.
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { digestOfJson } from '@/src/sync/nucleo/manifest';
import { useAuthStore, invitadoDelAparato } from '@/src/store/authStore';
import { TOLERANCIA_RELOJ_MS } from '@/src/store/relojDelMerge';

const KEY = 'acct::borradas';
/** El TTL del buzón: pasado, el aviso ya habría vencido solo. */
const VIGENCIA_MS = 30 * 24 * 60 * 60_000;

type Borrada = { d: string; at: number };

const storage = () => createSecureStorage('auth');

function vigentes(): Borrada[] {
  try {
    const v = JSON.parse(storage().getString(KEY) ?? '[]') as Borrada[];
    // Fechada en el futuro (reloj adelantado al borrar) no vencería nunca (O-7).
    return v.filter(b => Date.now() - b.at < VIGENCIA_MS && b.at - Date.now() <= TOLERANCIA_RELOJ_MS);
  } catch {
    return [];
  }
}

export async function anotarCuentasBorradas(ids: readonly string[]): Promise<void> {
  const nuevas = await Promise.all(ids.map(async id => ({ d: await digestOfJson(id), at: Date.now() })));
  storage().set(KEY, JSON.stringify([...vigentes(), ...nuevas]));
}

/** Volvió a entrar: su borrado se canceló. */
export async function olvidarCuentasBorradas(ids: readonly string[]): Promise<void> {
  const fuera = new Set(await Promise.all(ids.map(id => digestOfJson(id))));
  storage().set(KEY, JSON.stringify(vigentes().filter(b => !fuera.has(b.d))));
}

/** Lo vencido se borra de verdad, y todo si ya no queda quién lo vuelva a decir. */
export function purgarCuentasBorradas(): void {
  try {
    if (storage().getString(KEY) === undefined) return;
    const queda = useAuthStore.getState().identitySnapshot().known.length > 0 || invitadoDelAparato() !== null;
    const v = queda ? vigentes() : [];
    if (v.length > 0) storage().set(KEY, JSON.stringify(v));
    else storage().delete(KEY);
  } catch { /* se reintenta en el próximo arranque */ }
}

/** Cuáles de `ids` se borraron acá. Quien volvió a entrar tiene perfil de nuevo y no cuenta. */
export async function borradasAcaEntre(ids: readonly string[]): Promise<string[]> {
  const digests = new Set(vigentes().map(b => b.d));
  if (digests.size === 0) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (useAuthStore.getState().getStoredProfile(id)) continue;
    if (digests.has(await digestOfJson(id))) out.push(id);
  }
  return out;
}

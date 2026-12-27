/**
 * Las cuentas borradas desde este teléfono mientras queda otra (T-352). La
 * prenda del buzón es del aparato: al borrar la segunda, su purga se lleva el
 * último aviso de la primera, y el suyo lo tiene que repetir.
 *
 * Se guarda un digest del id, no el id, y sólo lo que vive el buzón.
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { digestOfJson } from '@/src/sync/nucleo/manifest';
import { useAuthStore } from '@/src/store/authStore';

const KEY = 'acct::borradas';
/** El TTL del buzón: pasado, el aviso ya habría vencido solo. */
const VIGENCIA_MS = 30 * 24 * 60 * 60_000;

type Borrada = { d: string; at: number };

const storage = () => createSecureStorage('auth');

function vigentes(): Borrada[] {
  try {
    const v = JSON.parse(storage().getString(KEY) ?? '[]') as Borrada[];
    return v.filter(b => Date.now() - b.at < VIGENCIA_MS);
  } catch {
    return [];
  }
}

export async function anotarCuentasBorradas(ids: readonly string[]): Promise<void> {
  const nuevas = await Promise.all(ids.map(async id => ({ d: await digestOfJson(id), at: Date.now() })));
  storage().set(KEY, JSON.stringify([...vigentes(), ...nuevas]));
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

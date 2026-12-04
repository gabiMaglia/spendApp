import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { toHex } from '@/src/sync/nucleo/hexBytes';

/**
 * El `reg_secret` del push (ADR-018, H-1): 32 bytes aleatorios por instalación.
 *
 * El servidor sólo guarda su hash. Sirve de prueba de que quien da de baja un
 * registro es quien lo hizo, sin atarlo a ninguna cuenta ni a ningún grupo.
 * Vive en SecureStore y no en MMKV porque quien lo lea puede borrar el
 * registro (no recibir avisos) — no es un dato de la cuenta.
 */
const CLAVE = 'push_reg_secret_v1';
const OPCIONES: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
/** El servidor acepta de 32 a 256 caracteres. */
const LARGO_MIN = 32;

let cache: string | null = null;

/**
 * El secreto de esta instalación, creándolo la primera vez. `null` si el
 * llavero no abre: el aparato queda sin push (degradado silencioso). Nunca se
 * inventa uno cuando la LECTURA falla — pisaría uno que existe y dejaría
 * registros huérfanos en el servidor.
 */
export async function leerOCrearSecreto(): Promise<string | null> {
  if (cache) return cache;
  let guardado: string | null;
  try {
    guardado = await SecureStore.getItemAsync(CLAVE, OPCIONES);
  } catch {
    return null;
  }
  if (guardado && guardado.length >= LARGO_MIN) return (cache = guardado);

  const nuevo = toHex(Crypto.getRandomBytes(32));
  try {
    await SecureStore.setItemAsync(CLAVE, nuevo, OPCIONES);
  } catch {
    return null; // un secreto que no sobrevive al reinicio deja filas huérfanas
  }
  return (cache = nuevo);
}

/** Sólo tests. */
export function __resetSecreto(): void {
  cache = null;
}

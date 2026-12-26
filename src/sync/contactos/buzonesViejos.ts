/**
 * Los buzones de contacto de mis identidades viejas (T-353). Quien me agregó
 * antes de que enlazara la cuenta guarda ese buzón, así que lo sigo leyendo.
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped } from '@/src/store/userScope';
import { misIdentidades } from '@/src/store/identityAlias';

const storage = createSecureStorage('users');
const K_VIEJOS = 'contact_secrets_viejos_v1';
/** La misma base con la que `contactChannel` guarda el secreto de cada cuenta. */
const K_SECRET = 'contact_secret_v1';

function lista(raw: string | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Se copian a esta cuenta la primera vez que se leen: el scope de donde salen
 * se purga a los 30 días del enlace. Los ids los dicen los alias de este
 * teléfono, nunca un sobre.
 */
export function secretosViejos(): string[] {
  const guardados = lista(readScoped(storage, K_VIEJOS));
  const todos = new Set(guardados);
  for (const id of misIdentidades().slice(1)) {
    const propio = storage.getString(`${K_SECRET}::u:${id}`);
    if (propio) todos.add(propio);
    lista(storage.getString(`${K_VIEJOS}::u:${id}`)).forEach(s => todos.add(s));
  }
  todos.delete(readScoped(storage, K_SECRET) ?? '');
  if (todos.size > guardados.length) writeScoped(storage, K_VIEJOS, JSON.stringify([...todos]));
  return [...todos];
}

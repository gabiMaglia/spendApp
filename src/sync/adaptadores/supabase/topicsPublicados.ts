import { createSecureStorage } from '@/src/utils/secureStorage';
import { activeUserId } from '@/src/store/userScope';

/**
 * En qué topics dejó sobres este aparato y cuándo (T-314 · SEG-4). El borrado
 * de cuenta los necesita aunque la invitación ya se haya completado o vencido,
 * o la foto sea una anterior. Sólo el topic (un hash): nunca el token.
 */

/** El TTL del buzón (30 días) con un día de margen: más viejo ya no existe. */
const VIGENCIA_MS = 31 * 24 * 60 * 60_000;
const KEY = 'topics_publicados_v1';

type Registro = Record<string, { at: number; de: string }>;

const storage = () => createSecureStorage('groupkeys');

function leer(): Registro {
  try {
    const v = JSON.parse(storage().getString(KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Registro) : {};
  } catch {
    return {};
  }
}

export function anotarTopicPublicado(topic: string, ahora: number = Date.now()): void {
  try {
    const vivos = Object.entries(leer()).filter(([, r]) => ahora - r.at < VIGENCIA_MS);
    const registro: Registro = Object.fromEntries(vivos);
    registro[topic] = { at: ahora, de: activeUserId() ?? '' };
    storage().set(KEY, JSON.stringify(registro));
  } catch { /* sin registro se publica igual */ }
}

export function topicsPublicadosPor(esDeLaCuenta: (uid: string) => boolean, ahora: number = Date.now()): string[] {
  return Object.entries(leer())
    .filter(([, r]) => ahora - r.at < VIGENCIA_MS && (!r.de || esDeLaCuenta(r.de)))
    .map(([topic]) => topic);
}

export function olvidarTopicsPublicados(topics: readonly string[]): void {
  const registro = leer();
  for (const t of topics) delete registro[t];
  storage().set(KEY, JSON.stringify(registro));
}

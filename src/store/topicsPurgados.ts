import { createSecureStorage } from '@/src/utils/secureStorage';

/**
 * T-398: cuándo borrar una cuenta purgó cada topic desde este aparato. La purga
 * es por aparato, así que se lleva también lo que publicó otra cuenta de acá:
 * con esto, ella lo da por vencido y lo publica de nuevo cuando entra. Es del
 * aparato (sin scope) y no nombra a nadie.
 */
const storage = createSecureStorage('auth');
const KEY = 'acct::purgados';
/** Lo que dura un sobre en el buzón: pasado eso no queda nada que reponer. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

function leer(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(storage.getString(KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function anotarPurga(topic: string): void {
  const ahora = Date.now();
  const vigentes = Object.entries(leer()).filter(([, at]) => ahora - at < TTL_MS);
  storage.set(KEY, JSON.stringify({ ...Object.fromEntries(vigentes), [topic]: ahora }));
}

/** 0 si nunca se purgó. */
export const purgadoEn = (topic: string): number => leer()[topic] ?? 0;

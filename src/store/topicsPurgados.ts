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

/** Las vigentes: lo vencido se borra al leer. */
function leer(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(storage.getString(KEY) ?? '{}');
    if (!v || typeof v !== 'object') return {};
    const todas = Object.entries(v as Record<string, number>);
    const vigentes = todas.filter(([, at]) => Date.now() - at < TTL_MS);
    if (vigentes.length < todas.length) guardar(Object.fromEntries(vigentes));
    return Object.fromEntries(vigentes);
  } catch {
    return {};
  }
}

function guardar(marcas: Record<string, number>): void {
  if (Object.keys(marcas).length === 0) storage.delete(KEY);
  else storage.set(KEY, JSON.stringify(marcas));
}

export function anotarPurga(topic: string): void {
  guardar({ ...leer(), [topic]: Date.now() });
}

/** 0 si nunca se purgó. */
export const purgadoEn = (topic: string): number => leer()[topic] ?? 0;

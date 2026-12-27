/**
 * T-404: la cuenta de `nucleo/drainFailures` vive en memoria, así que quien
 * abre y cierra la app no llegaba nunca a los tres intentos y el grupo quedaba
 * trabado detrás de una rebanada que siempre lanza. Acá se cuentan además las
 * aperturas que fallaron, en disco.
 */
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped } from '@/src/store/userScope';
import { APP_VERSION } from '@/src/constants/version';
import { recordError } from '@/src/services/errorLog';
import { registrarFalloDeAplicacion, agotoReintentos, DRAIN_MAX_REINTENTOS } from '@/src/sync/nucleo/drainFailures';

/** Una falla pasajera no gasta el cupo por reabrir varias veces seguidas. */
export const SEPARACION_ENTRE_APERTURAS_MS = 10 * 60_000;
const MAXIMO = 50;
const BASE = 'apply_failed_v1';

const storage = createSecureStorage('groupkeys');

type Falla = { n: number; at: number; v: string; perdida?: boolean };
type Fallas = Record<string, Falla>;

const clave = (topic: string, seq: number) => `${topic}:${seq}`;

function leer(): Fallas {
  try {
    return JSON.parse(readScoped(storage, BASE) ?? '{}') as Fallas;
  } catch {
    return {};
  }
}

function guardar(fallas: Fallas): void {
  writeScoped(storage, BASE, JSON.stringify(Object.fromEntries(Object.entries(fallas).slice(-MAXIMO))));
}

/** Anota la falla y dice si la rebanada ya se da por perdida. */
export function anotarFalla(topic: string, seq: number, error: unknown): boolean {
  registrarFalloDeAplicacion(topic, seq, error);
  const fallas = leer();
  const previa = fallas[clave(topic, seq)];
  if (previa?.perdida) return true;

  const ahora = Date.now();
  const cuenta = !previa || Math.abs(ahora - previa.at) >= SEPARACION_ENTRE_APERTURAS_MS;
  const falla: Falla = cuenta ? { n: (previa?.n ?? 0) + 1, at: ahora, v: APP_VERSION } : previa;
  const perdida = falla.n >= DRAIN_MAX_REINTENTOS || agotoReintentos(topic, seq);
  if (perdida) {
    recordError({
      message: `sync.apply_abandonado topic=${topic.slice(0, 8)} seq=${seq} version=${APP_VERSION}`,
      fatal: false,
      screen: 'sync',
    });
  }
  guardar({ ...fallas, [clave(topic, seq)]: { ...falla, perdida } });
  return perdida;
}

export function olvidarFalla(topic: string, seq: number): void {
  const fallas = leer();
  if (!fallas[clave(topic, seq)]) return;
  delete fallas[clave(topic, seq)];
  guardar(fallas);
}

/**
 * Otra versión de la app puede ser justo la que sabe leer lo abandonado, y el
 * cursor ya lo pasó. Devuelve desde dónde releer (`Infinity` si no hay nada).
 * Lo abandonado recibe un solo intento, para no volver a trabar el grupo; lo
 * que todavía tenía cupo arranca de cero.
 */
export function retomarLoAbandonado(topic: string, rebobinar: (seq: number) => void): number {
  const fallas = leer();
  const viejas = Object.entries(fallas).filter(([k, f]) => k.startsWith(`${topic}:`) && f.v !== APP_VERSION);
  if (viejas.length === 0) return Infinity;

  const perdidas = viejas.filter(([, f]) => f.perdida).map(([k]) => Number(k.slice(topic.length + 1)));
  const desde = perdidas.length > 0 ? Math.min(...perdidas) - 1 : Infinity;
  // El cursor primero: si la app se corta, la anotación sigue ahí.
  if (desde !== Infinity) rebobinar(desde);
  // Con la versión actual, para rebobinar una sola vez.
  for (const [k, f] of viejas) {
    if (f.perdida) fallas[k] = { n: DRAIN_MAX_REINTENTOS - 1, at: 0, v: APP_VERSION, perdida: false };
    else delete fallas[k];
  }
  guardar(fallas);
  return desde;
}

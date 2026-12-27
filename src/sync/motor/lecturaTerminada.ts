/**
 * T-309: el motor avisa «terminó una lectura completa, y salió ok / falló».
 *
 * Es una señal GENERAL (sesión caída, sin buzón, la cadena entera rechazó o se
 * colgó): los errores por grupo siguen tragados a propósito dentro del drenaje
 * y no llegan hasta acá. Vive en un módulo aparte, sin imports del motor,
 * para que la UI se suscriba sin arrastrar toda la cadena de sync.
 */
type Oyente = (ok: boolean) => void;

const oyentes = new Set<Oyente>();
let ultima: { ok: boolean; en: number } | null = null;
let enVuelo = false;
let releer: (() => void) | null = null;

/** El motor empezó una lectura completa (sin terminarla todavía). */
export function avisarInicioDeLectura(): void {
  enVuelo = true;
}

export function lecturaEnVuelo(): boolean {
  return enVuelo;
}

export function avisarLectura(ok: boolean): void {
  enVuelo = false;
  ultima = { ok, en: Date.now() };
  for (const o of [...oyentes]) o(ok);
}

export function alTerminarLectura(oyente: Oyente): () => void {
  oyentes.add(oyente);
  return () => { oyentes.delete(oyente); };
}

/** La última lectura terminada (para un tap que llega justo después de ella). */
export function ultimaLectura(): { ok: boolean; en: number } | null {
  return ultima;
}

/** Cuánto se espera al buzón antes de seguir sin él (T-387). */
export const TOPE_ESPERA_DE_LECTURA_MS = 8_000;

/**
 * Llama `seguir` una sola vez: cuando termine la próxima lectura, bien o mal, o
 * al vencer el tope. Devuelve cómo cancelar la espera.
 */
export function trasLaProximaLectura(seguir: () => void): () => void {
  let soltar = () => {};
  const listo = () => { soltar(); seguir(); };
  const tope = setTimeout(listo, TOPE_ESPERA_DE_LECTURA_MS);
  const off = alTerminarLectura(listo);
  soltar = () => { clearTimeout(tope); off(); soltar = () => {}; };
  return () => soltar();
}

/** Cambio de cuenta: las lecturas de la anterior no valen para la que entra. */
export function olvidarLecturas(): void {
  ultima = null;
  enVuelo = false;
}

/** El motor registra acá cómo releer todo; la UI lo pide sin importar el motor. */
export function registrarRelectura(fn: (() => void) | null): void {
  releer = fn;
}

export function pedirRelectura(): void {
  if (releer) releer();
  else avisarLectura(false);
}

/** Sólo tests: los oyentes de módulo (el store) se conservan. */
export function __resetLecturaTerminada(): void {
  ultima = null;
  enVuelo = false;
  releer = null;
}

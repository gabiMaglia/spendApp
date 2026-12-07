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
let releer: (() => void) | null = null;

export function avisarLectura(ok: boolean): void {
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
  releer = null;
}

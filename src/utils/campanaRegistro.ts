import type { RefObject } from 'react';

/**
 * T-309: dónde está la campana en la ventana, para que el cuadrado de
 * «Buscando novedades…» aterrice justo encima. Cada `NoticeBell` montado se
 * registra; hay uno por tab y las que no están a la vista miden fuera de
 * pantalla o en cero, así que se elige la primera que cae dentro de la ventana.
 */
type Medible = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };

const campanas = new Set<RefObject<Medible | null>>();

export function registrarCampana(ref: RefObject<Medible | null>): () => void {
  campanas.add(ref);
  return () => { campanas.delete(ref); };
}

export type RectCampana = { x: number; y: number; ancho: number; alto: number };

function medir(ref: RefObject<Medible | null>): Promise<RectCampana | null> {
  return new Promise(resolve => {
    const nodo = ref.current;
    if (!nodo) return resolve(null);
    nodo.measureInWindow((x, y, ancho, alto) => resolve({ x, y, ancho, alto }));
  });
}

/** `null` si ninguna campana está a la vista (p. ej. en una pantalla sin header). */
export async function medirCampana(ventana: { ancho: number; alto: number }): Promise<RectCampana | null> {
  for (const ref of [...campanas].reverse()) {
    const r = await medir(ref);
    if (r && r.ancho > 0 && r.x >= 0 && r.x + r.ancho <= ventana.ancho && r.y >= 0 && r.y < ventana.alto) return r;
  }
  return null;
}

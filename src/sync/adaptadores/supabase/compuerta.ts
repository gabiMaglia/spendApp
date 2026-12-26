/**
 * Compuerta de envíos (T-314). Mientras se borra una cuenta nada más puede
 * entrar al buzón: un debounce, un reintento o un pedido que ya iba en camino
 * volvería a llenarlo después de la purga, con el nombre y la foto adentro.
 * Vive en el transporte porque es el único punto por el que pasan todos.
 */

let cerrada = false;
let conPermiso = false;
const enVuelo = new Set<Promise<unknown>>();

export function cerrarEnvios(): void { cerrada = true; }
export function abrirEnvios(): void { cerrada = false; }

/** El único que pasa con la compuerta cerrada: el estado final del borrado. */
export function permitirEnvio<T>(enviar: () => T): T {
  conPermiso = true;
  try {
    return enviar();   // `pasarPorCompuerta` se evalúa sincrónicamente acá adentro
  } finally {
    conPermiso = false;
  }
}

/** ¿El envío en curso es un estado final del borrado? */
export function esDelBorrado(): boolean { return conPermiso; }

export function pasarPorCompuerta<T>(enviar: () => Promise<T>, rechazo: T): Promise<T> {
  if (cerrada && !conPermiso) return Promise.resolve(rechazo);
  const p = enviar();
  enVuelo.add(p);
  const soltar = () => { enVuelo.delete(p); };
  void p.then(soltar, soltar);
  return p;
}

/** Espera lo que ya había salido: purgar antes de que aterrice no sirve. */
export async function esperarEnviosEnVuelo(): Promise<void> {
  await Promise.allSettled([...enVuelo]);
}

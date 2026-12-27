import { useCallback, useEffect, useRef } from 'react';

/**
 * Para los botones que CREAN un registro: cada toque generaría un id nuevo y la
 * pantalla tarda en irse, así que un doble toque duplicaba (EXP-4).
 *
 * `accion` devuelve `true` si creó: desde ahí no corre más. Con `false` o una
 * excepción queda disponible. En una hoja que no se desmonta, pasar `abierta`:
 * reabrirla la vuelve a habilitar.
 */
export function useUnaSolaVez<A extends unknown[]>(
  accion: (...args: A) => boolean,
  abierta?: boolean,
): (...args: A) => void {
  const hecho = useRef(false);
  const ultima = useRef(accion);
  ultima.current = accion;

  useEffect(() => {
    if (abierta) hecho.current = false;
  }, [abierta]);

  return useCallback((...args: A) => {
    if (hecho.current) return;
    hecho.current = true;
    let creo = false;
    try {
      creo = ultima.current(...args);
    } finally {
      hecho.current = creo;
    }
  }, []);
}

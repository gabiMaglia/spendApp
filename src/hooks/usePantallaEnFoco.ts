import { useContext, useEffect, useState } from 'react';
import { NavigationContext } from '@react-navigation/native';

/**
 * ¿La pantalla es la que se está mirando? Las pestañas quedan montadas al
 * salir, y un `Modal` suyo saldría encima de cualquier otra.
 *
 * `useContext` y no `useIsFocused`, que tira sin navegador (tests); ahí cuenta
 * como en foco.
 */
export function usePantallaEnFoco(): boolean {
  const navegacion = useContext(NavigationContext);
  const [enFoco, setEnFoco] = useState(() => navegacion?.isFocused() ?? true);

  useEffect(() => {
    if (!navegacion) return;
    setEnFoco(navegacion.isFocused());
    const sinFocus = navegacion.addListener('focus', () => setEnFoco(true));
    const sinBlur = navegacion.addListener('blur', () => setEnFoco(false));
    return () => { sinFocus(); sinBlur(); };
  }, [navegacion]);

  return enFoco;
}

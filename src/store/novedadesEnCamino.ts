import { create } from 'zustand';
import { alTerminarLectura, lecturaEnVuelo, pedirRelectura, ultimaLectura } from '@/src/sync/motor/lecturaTerminada';

/**
 * T-309: «novedades en camino». Tras tocar la push remota hay un hueco entre
 * que la app abre y que la sync trae lo nuevo; este estado lo llena.
 *
 * - `buscando`: se tocó la push (o se reintentó) y la primera lectura completa
 *   posterior todavía no terminó.
 * - `error`: esa lectura falló, venció el tope, o no hay buzón/sesión. Es una
 *   señal GENERAL — los errores por grupo no llegan acá.
 * - `animando`: el cuadrado grande sigue en pantalla; mientras dure, la campana
 *   no cambia (el cuadrado «aterriza» en ella). Es sólo de la UI.
 *
 * Nada de esto se persiste: es de ESTE arranque.
 */
export type EstadoNovedades = 'idle' | 'buscando' | 'error';

/** Sin conexión la lectura puede no volver nunca; a los 15 s se rinde. */
export const TOPE_BUSQUEDA_MS = 15_000;
/** Una lectura ok terminada hace menos que esto cuenta como «la de este tap». */
const VENTANA_LECTURA_RECIENTE_MS = 3_000;

interface NovedadesState {
  estado: EstadoNovedades;
  animando: boolean;
  iniciarPorPush: () => void;
  reintentar: () => void;
  terminarAnimacion: () => void;
  reiniciar: () => void;
}

let tope: ReturnType<typeof setTimeout> | null = null;

function soltarTope() {
  if (tope) { clearTimeout(tope); tope = null; }
}

export const useNovedadesEnCamino = create<NovedadesState>((set, get) => {
  function armarBusqueda() {
    soltarTope();
    set({ estado: 'buscando' });
    tope = setTimeout(() => resolver(false), TOPE_BUSQUEDA_MS);
  }

  return {
    estado: 'idle',
    animando: false,

    iniciarPorPush: () => {
      set({ animando: true });
      // Un segundo tap con la búsqueda en curso no rearma tope ni relee.
      if (get().estado === 'buscando') return;
      armarBusqueda();
      // La lectura de este mismo arranque pudo terminar antes de que el tap
      // llegara hasta acá (app cerrada): esa es la que el usuario espera.
      const u = ultimaLectura();
      if (u?.ok && Date.now() - u.en < VENTANA_LECTURA_RECIENTE_MS) { resolver(true); return; }
      // Ni una lectura en vuelo ni una reciente: esperar al poll dejaría 15 s
      // girando para terminar en un «!» falso. Se pide una ahora.
      if (!lecturaEnVuelo()) pedirRelectura();
    },

    reintentar: () => {
      if (get().estado !== 'error') return;
      set({ animando: false });
      armarBusqueda();
      pedirRelectura();
    },

    terminarAnimacion: () => set({ animando: false }),

    reiniciar: () => { soltarTope(); set({ estado: 'idle', animando: false }); },
  };
});

// Una lectura que termina: apaga `buscando`, y un poll ok también limpia un
// `error` viejo. Fuera de ambos estados no enciende nada por sí sola.
alTerminarLectura(ok => {
  const { estado } = useNovedadesEnCamino.getState();
  if (estado === 'idle') return;
  if (estado === 'error' && !ok) return;
  resolver(ok);
});

function resolver(ok: boolean) {
  soltarTope();
  useNovedadesEnCamino.setState({ estado: ok ? 'idle' : 'error' });
}

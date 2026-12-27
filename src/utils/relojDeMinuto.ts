import { AppState } from 'react-native';

/**
 * Un solo reloj para todo lo que dice «hace N min». Corre sólo mientras alguien
 * lo mira, y avisa también al volver del segundo plano, donde los timers no corren.
 */
const oyentes = new Set<() => void>();
let apagar: (() => void) | undefined;

const avisar = () => oyentes.forEach(f => f());

function prender(): () => void {
  const cada = setInterval(avisar, 60_000);
  const sub = AppState.addEventListener('change', estado => { if (estado === 'active') avisar(); });
  return () => { clearInterval(cada); sub.remove(); };
}

export function suscribirReloj(f: () => void): () => void {
  oyentes.add(f);
  apagar ??= prender();
  return () => {
    oyentes.delete(f);
    if (oyentes.size === 0) { apagar?.(); apagar = undefined; }
  };
}

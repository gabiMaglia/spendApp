/** Avisa que cambió algún contacto guardado (T-207). Sin datos: se leen de `contactPeers`. */
const oyentes = new Set<() => void>();

export function suscribirContactos(alCambiar: () => void): () => void {
  oyentes.add(alCambiar);
  return () => { oyentes.delete(alCambiar); };
}

export function avisarCambioDeContactos(): void {
  oyentes.forEach(f => f());
}

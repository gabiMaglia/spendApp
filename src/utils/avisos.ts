/** Lista de oyentes para un dato que no vive en un store (`useSyncExternalStore`). */
export function crearAvisos() {
  const oyentes = new Set<() => void>();
  return {
    suscribir(oyente: () => void): () => void {
      oyentes.add(oyente);
      return () => { oyentes.delete(oyente); };
    },
    avisar(): void {
      oyentes.forEach(oyente => oyente());
    },
  };
}

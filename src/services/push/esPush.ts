/**
 * ¿La notificación llegó por push remoto? El `trigger` de las locales es
 * `null` (o de calendario/tiempo); el de las remotas es `{ type: 'push' }`.
 * Se mira sin tipar de más: el union de expo-notifications no expone `type`
 * en todas sus ramas.
 */
export function esPush(notificacion: { request?: { trigger?: unknown } } | null | undefined): boolean {
  const trigger = notificacion?.request?.trigger as { type?: unknown } | null | undefined;
  return trigger?.type === 'push';
}

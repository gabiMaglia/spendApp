import { cargarNotificaciones } from '@/src/services/nativoNotificaciones';
import { esPush } from '@/src/services/push/esPush';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';

/**
 * T-309: sólo la push remota («Hay novedades en tus grupos») enciende la
 * búsqueda animada. Los avisos locales y el resumen (con `destino`) no.
 */
function atenderTap(
  r: { notification: { request: { content: { data?: unknown }; trigger?: unknown } } },
  navegar: (destino: string) => void,
): void {
  const destino = (r.notification.request.content.data as { destino?: unknown } | undefined)?.destino;
  if (typeof destino === 'string') navegar(destino);
  else if (esPush(r.notification)) useNovedadesEnCamino.getState().iniciarPorPush();
}

/**
 * Al tocar una notificación que trae `destino` (hoy sólo el resumen), navega.
 * Los avisos individuales no lo traen y siguen abriendo la app sin más.
 * Devuelve la baja de la suscripción.
 */
export function onNotificationTap(navegar: (destino: string) => void): () => void {
  const Notifications = cargarNotificaciones();
  if (!Notifications) return () => {};
  try {
    const sub = Notifications.addNotificationResponseReceivedListener(r => {
      // Se marca aunque no navegue: el mismo tap queda como "última respuesta"
      // y el arranque no debe reatenderlo.
      atendidas.add(r.notification.request.identifier);
      atenderTap(r, navegar);
    });
    return () => sub.remove();
  } catch {
    return () => {};
  }
}

/** Identifiers de respuestas ya atendidas: evita re-navegar al re-renderizar o volver de background. */
const atendidas = new Set<string>();

export function olvidarRespuestasAtendidas(): void {
  atendidas.clear();
}

/**
 * Tap con la app CERRADA: el listener no existía todavía cuando el sistema
 * entregó la respuesta, así que se la pide al módulo (`getLastNotificationResponse`,
 * la versión síncrona; la Async está deprecada en SDK 54). El llamador decide
 * CUÁNDO (sesión lista y router montado); acá sólo se garantiza "una vez por respuesta".
 */
export function atenderRespuestaDeArranque(navegar: (destino: string) => void): void {
  const Notifications = cargarNotificaciones();
  if (!Notifications) return;
  try {
    const r = Notifications.getLastNotificationResponse();
    if (!r) return;
    const id = r.notification.request.identifier;
    if (atendidas.has(id)) return;
    atendidas.add(id);
    atenderTap(r, navegar);
  } catch {
    // best effort, como el resto del módulo
  }
}

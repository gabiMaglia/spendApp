import { AppState } from 'react-native';
import i18n from '@/src/i18n';
import { createStorage } from '@/src/utils/createStorage';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import { isRelayConfigured } from '@/src/sync/adaptadores/supabase/relay';
import { alConseguirSesion } from '@/src/sync/sesion/sessionStatus';
import { crearRegistradorPush, type Idioma, type RegistradorPush } from './registroPush';
import { leerOCrearSecreto } from './regSecret';
import { registrarPushRpc, desregistrarPushRpc } from './pushPorRpc';
import { permisoConcedido, tokenExpo, alCambiarToken, limpiarPushMostradas } from './pushNativo';
import { topicsDeMisGrupos } from './topicsDeGrupos';

/**
 * Cableado del push sin contenido (T-299, ADR-018): enchufa `registroPush` a
 * los eventos de la app. Cada evento sólo PIDE reconciliar; el dedupe y el tope
 * de altas por hora los resuelve el registrador.
 */

/** Marca de aparato (no de cuenta): ¿quedó algo registrado en el servidor? */
const marca = createStorage('push');
const CLAVE_REGISTRADO = 'registrado';

/** Expo no responde a cada poll: el token se recuerda por corrida. */
const ESPERA_SIN_TOKEN_MS = 5 * 60_000;
let tokenCache: { valor: string | null; hasta: number } | null = null;

async function tokenConCache(): Promise<string | null> {
  const ahora = Date.now();
  if (tokenCache && (tokenCache.valor || ahora < tokenCache.hasta)) return tokenCache.valor;
  const valor = await tokenExpo();
  // Un fallo (Android sin Firebase, sin red) no se vuelve a intentar en cada disparo.
  tokenCache = { valor, hasta: ahora + ESPERA_SIN_TOKEN_MS };
  return valor;
}

function idiomaActual(): Idioma {
  const l = (i18n.language ?? 'es').slice(0, 2);
  return l === 'en' || l === 'pt' ? l : 'es';
}

let registrador: RegistradorPush | null = null;

function obtener(): RegistradorPush {
  return (registrador ??= crearRegistradorPush({
    relayConfigurado: isRelayConfigured,
    haySesionDeApp: () => !!useAuthStore.getState().currentUser,
    sesionCargada: () => !useAuthStore.getState().isLoading,
    permiso: permisoConcedido,
    tokenExpo: tokenConCache,
    topics: topicsDeMisGrupos,
    idioma: idiomaActual,
    secreto: leerOCrearSecreto,
    registrar: registrarPushRpc,
    desregistrar: desregistrarPushRpc,
    ahora: Date.now,
    hayRegistro: {
      leer: () => marca.getBoolean(CLAVE_REGISTRADO) ?? false,
      escribir: (b) => marca.set(CLAVE_REGISTRADO, b),
    },
  }));
}

/**
 * Engancha el registro a la app. Se llama una vez desde el layout raíz.
 * Devuelve la baja de todas las suscripciones.
 */
export function iniciarPush(): () => void {
  const reg = obtener();
  const pedir = () => reg.pedir();

  const bajas = [
    // usuario nuevo o ausente (login, logout, cambio de cuenta)
    useAuthStore.subscribe((s, p) => {
      if (s.currentUser?.id !== p.currentUser?.id || s.isLoading !== p.isLoading) pedir();
    }),
    // grupos que entran o salen, o claves que llegan
    useGroupStore.subscribe((s, p) => { if (s.groups !== p.groups) pedir(); }),
    useGroupKeyStore.subscribe((s, p) => { if (s.keys !== p.keys) pedir(); }),
    // el invitado recién consiguió su sesión anónima del buzón
    alConseguirSesion(pedir),
    alCambiarToken(() => { tokenCache = null; pedir(); }),
  ];

  const onIdioma = () => pedir();
  i18n.on('languageChanged', onIdioma);

  const appState = AppState.addEventListener('change', estado => {
    if (estado !== 'active') return;
    // «Hay novedades» ya no dice nada una vez que la app está abierta.
    void limpiarPushMostradas();
    pedir(); // también detecta un permiso concedido o revocado en Ajustes
  });

  pedir(); // arranque
  return () => {
    for (const b of bajas) b();
    i18n.off('languageChanged', onIdioma);
    appState.remove();
    reg.detener();
  };
}

/** Baja del registro (logout, borrar cuenta). Sin el SQL 015 sólo entra con la sesión del buzón viva. */
export function darDeBajaPush(): Promise<void> {
  return obtener().darDeBaja();
}

/** Sólo tests. */
export function __resetPush(): void {
  registrador?.detener();
  registrador = null;
  tokenCache = null;
  marca.clearAll();
}

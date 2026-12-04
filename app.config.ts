import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Variantes de la app (T-280). El build `development` lleva otro identificador para
 * instalarse AL LADO de la productiva: con el mismo, iOS lo trataba como la misma app y
 * reemplazaba la de la App Store junto con los datos locales del dueño del teléfono.
 * Doc: https://docs.expo.dev/build-reference/variants/
 */
const SUFIJO_DEV = '.dev';

export function aplicarVariante(config: ExpoConfig, variante: string | undefined): ExpoConfig {
  if (variante !== 'development') return config;

  const ios = config.ios && { ...config.ios };
  if (ios) {
    if (ios.bundleIdentifier) ios.bundleIdentifier += SUFIJO_DEV;
    // Los universal links de producción no son de esta app: si los reclamara, iOS podría
    // abrir los links reales en la de desarrollo.
    delete ios.associatedDomains;
  }
  const android = config.android && { ...config.android };
  if (android?.package) android.package += SUFIJO_DEV;

  return {
    ...config,
    name: `${config.name} Dev`,
    // Esquema propio por lo mismo: `hushsplit://` tiene que abrir siempre la productiva.
    scheme: 'hushsplit-dev',
    ...(ios && { ios }),
    ...(android && { android }),
  };
}

/**
 * El google-services.json trae la API key de Firebase, y el repo es público: no se
 * versiona. EAS lo monta como variable de entorno de tipo archivo y expone su ruta
 * en GOOGLE_SERVICES_JSON; en local se usa el de la raíz (ignorado por git). Un solo
 * archivo trae los dos paquetes, el de producción y el `.dev`.
 * Doc: https://docs.expo.dev/eas/environment-variables/manage/
 */
export function rutaGoogleServices(env: Record<string, string | undefined>): string {
  return env.GOOGLE_SERVICES_JSON ?? './google-services.json';
}

export function conGoogleServices(config: ExpoConfig, env: Record<string, string | undefined>): ExpoConfig {
  if (!config.android) return config;
  return { ...config, android: { ...config.android, googleServicesFile: rutaGoogleServices(env) } };
}

// app.json sigue siendo la fuente; esto sólo ajusta la variante de desarrollo.
// APP_VARIANT lo pone eas.json en el perfil `development`. La función vive acá y no en
// src/: Expo evalúa este archivo sin transpilar los .ts que importe.
export default ({ config }: ConfigContext): ExpoConfig =>
  conGoogleServices(aplicarVariante(config as ExpoConfig, process.env.APP_VARIANT), process.env);

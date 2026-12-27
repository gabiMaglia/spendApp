/**
 * Guard de build (T-099): un build de EAS que no sea `development` no sale sin las variables
 * que la app necesita. Sin las de Supabase la sync se apaga EN SILENCIO.
 *
 * Mira sólo PRESENCIA. Nunca imprime ni compara un valor.
 * Lo corre EAS como `eas-build-post-install` (package.json). Fuera de EAS no hace nada.
 */
const REQUERIDAS = [
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_GOOGLE_CLIENT_ID_WEB',
  'EXPO_PUBLIC_GOOGLE_CLIENT_ID_IOS',
  // T-147 (P-3): sin esto el captcha no carga, y sin captcha no hay sesión
  // anónima — el modo invitado se apaga en silencio.
  'EXPO_PUBLIC_TURNSTILE_SITEKEY',
  'EXPO_PUBLIC_TURNSTILE_HOSTNAME',
];
// Se excluye en vez de enumerar (T-324): `apk-directo` nació fuera de la lista y
// su APK podía salir con la sync apagada.
const PERFIL_SIN_CHEQUEO = 'development';

function faltantes(env, perfil) {
  if (perfil === PERFIL_SIN_CHEQUEO) return [];
  return REQUERIDAS.filter(nombre => typeof env[nombre] !== 'string' || env[nombre].trim() === '');
}

function main(env = process.env, log = console.error) {
  if (!env.EAS_BUILD) return 0;
  const perfil = env.EAS_BUILD_PROFILE;
  const lista = faltantes(env, perfil);
  if (lista.length === 0) return 0;
  log(`Build "${perfil}" sin configuración. Faltan en el entorno de EAS: ${lista.join(', ')}`);
  return 1;
}

module.exports = { REQUERIDAS, faltantes, main };

if (require.main === module) process.exitCode = main();

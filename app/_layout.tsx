import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { enableFreeze } from 'react-native-screens';
import 'react-native-reanimated';
import 'react-native-get-random-values';

import '@/src/i18n'; // inicializar i18next antes de cualquier render
import { bootstrapSecureStorage, consumirAvisoDatosPerdidos } from '@/src/utils/secureStorage';
import { verificarAparato } from '@/src/sync/sesion/aparatoClonado';
import { ofrecerFusionPendiente } from '@/src/screens/auth/fusionDeInvitado';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { Colors } from '@/src/constants/colors';
import { syncAndroidNavigationBar } from '@/src/services/androidNavigationBar';
import { AnimatedSplash } from '@/src/components/AnimatedSplash';
import { useAuthStore } from '@/src/store/authStore';
import { useThemeStore } from '@/src/store/themeStore';
import { rehydrateForActiveUser, subscribeSessionRehydrate } from '@/src/store/session';
import { registrarVaciadoEnBackground } from '@/src/store/flushOnBackground';
import { iniciarReintentoDeBorrado } from '@/src/services/reintentoDeBorrado';
import { limpiarCacheDeArchivos } from '@/src/services/cacheDeArchivos';
import { purgarCuentasBorradas } from '@/src/services/cuentasBorradas';
import { tomarEnlacePendiente } from '@/src/utils/enlacePendiente';
import { useEnlacesEntrantes } from '@/src/hooks/useEnlacesEntrantes';
import { installNotificationHandler } from '@/src/services/notifications';
import { onNotificationTap, atenderRespuestaDeArranque } from '@/src/services/notificacionTap';
import { iniciarPush } from '@/src/services/push/iniciarPush';
import { installGlobalErrorHandler } from '@/src/services/globalErrorHandler';
import { ErrorBoundary } from '@/src/components/ErrorBoundary';
import { NovedadesOverlay } from '@/src/components/NovedadesOverlay';
import { exportarDiagnostico } from '@/src/services/exportDiagnostico';
import { useEntryGateStore } from '@/src/store/entryGateStore';
import { decidirNavegacionAuthGuard } from '@/src/navigation/authGuardDecision';

// A nivel de módulo, no dentro de un componente: el handler tiene que estar
// registrado ANTES de que llegue el primer aviso. Sin él, expo-notifications
// descarta en silencio todo lo que llegue con la app en primer plano.
installNotificationHandler();

/**
 * También a nivel de módulo, y por la misma razón llevada al extremo: lo que
 * este handler existe para ver son los errores del arranque, que ocurren antes
 * de que ningún componente haya montado (T-078 · §5.3). Si `ErrorUtils` no está
 * —es API interna de React Native—, esto no hace nada y la app arranca igual.
 */
installGlobalErrorHandler();

/**
 * T-202 (PO, rendimiento en gama baja): las cuatro tabs quedan MONTADAS
 * después de la primera visita (`lazy` de expo-router/React Navigation, que
 * es `true` por default, no cambia). Sin esto, una tab en segundo plano sigue
 * re-renderizando con CUALQUIER cambio de store —un aviso, un gasto que
 * llega por sync— aunque no se vea; en un aparato de gama baja esos renders
 * de fondo compiten por el mismo hilo de JS con la animación de cambiar de
 * tab, y eso es lo que se siente como demora al entrar. `enableFreeze()` es
 * el interruptor global (react-native-screens); `freezeOnBlur` en cada
 * `Tabs.Screen` (`app/(tabs)/_layout.tsx`) es lo que lo activa por pantalla.
 * Sin cambio de comportamiento: la tab VISIBLE sigue actualizándose en vivo
 * igual que siempre, esto sólo pausa las que no se ven.
 */
enableFreeze(true);

export const unstable_settings = {
  anchor: '(tabs)',
};

function AuthGuard() {
  const segments = useSegments();
  const router = useRouter();
  const { currentUser, isLoading, hydrate } = useAuthStore();
  const hydrateTheme    = useThemeStore(s => s.hydrate);
  const { t } = useTranslation();

  useEffect(() => {
    // Tema en claro y síncrono: se puede hidratar ya (evita flash).
    hydrateTheme();

    // Stores sensibles: primero abrimos los buckets cifrados con la clave v2
    // del llavero (haciendo el arranque en limpio de una sola vez, T-124 L-E,
    // si todavía no corrió), recién ahí hidratamos los datos de la cuenta
    // activa. authStore arranca isLoading:true, así que el AuthGuard espera
    // este await.
    let active = true;
    let bajaReintento: (() => void) | undefined;
    (async () => {
      await bootstrapSecureStorage();
      if (!active) return;
      // T-248: iPhone nuevo cuyo respaldo no trajo la clave → se arrancó en
      // limpio; se avisa una sola vez en vez de dejar la app vacía en silencio.
      if (consumirAvisoDatosPerdidos()) {
        Alert.alert(t('error.datos_perdidos_title'), t('error.datos_perdidos_body'));
      }
      // T-250: ¿este MMKV es de OTRO aparato (clon / restaurado)? Va antes de
      // hidratar y de arrancar el relay: nadie puede firmar ni publicar con el
      // device_id heredado. No tira; llavero ilegible = reintenta mañana.
      await verificarAparato();
      if (!active) return;
      hydrate();                 // carga la sesión (cuál cuenta está activa)
      rehydrateForActiveUser();  // carga los datos SCOPEADOS de esa cuenta
      ofrecerFusionPendiente(t);

      // Un borrado de cuenta que quedó a medias —sin red, o con la app cerrada
      // en el medio— se termina acá. No bloquea: el arranque no espera a la
      // red, y el reintento sigue solo mientras quede algo (T-314).
      // Va en el layout raíz y no en la re-hidratación por cuenta porque
      // después de borrar NO hay cuenta activa que la dispare.
      bajaReintento = iniciarReintentoDeBorrado();
      // Caché de sesiones anteriores (T-367) y huella vencida (T-359).
      limpiarCacheDeArchivos();
      purgarCuentasBorradas();
    })();

    // Re-hidrata al cambiar de cuenta (login / logout / switch de usuario).
    const unsub = subscribeSessionRehydrate();
    // Vacía YA las escrituras diferidas (T-156) al dejar el primer plano —
    // fila U2 de la tabla: sin esto, una escritura programada hace menos de
    // 300ms antes de minimizar la app se podía perder.
    const unsubBackground = registrarVaciadoEnBackground();
    return () => { active = false; unsub(); unsubBackground(); bajaReintento?.(); };
  }, []);

  const entryGate = useEntryGateStore(s => s.estado);

  // T-295: el tap en el resumen de avisos abre la pestaña Actividad.
  useEffect(() => onNotificationTap(destino => router.push(destino as any)), [router]);

  // T-299 (ADR-018): registro del push sin contenido. No pide el permiso: sólo
  // se registra si el usuario ya lo concedió por las notificaciones locales.
  useEffect(() => iniciarPush(), []);

  useEffect(() => {
    const inAuth = segments[0] === 'auth';
    const { accion } = decidirNavegacionAuthGuard({
      isLoading, hayUsuario: !!currentUser, inAuth, gate: entryGate,
    });
    switch (accion) {
      case 'ir_a_auth':
        router.replace('/auth');
        return;
      case 'ir_a_verify':
        // T-147 (fila 9): la app no pasa a las tabs hasta que hay sesión del
        // buzón o la persona elige seguir sin verificar (`verify.tsx`).
        router.replace('/auth/verify');
        return;
      case 'ir_a_tabs': {
        router.replace('/(tabs)');
        const pendiente = tomarEnlacePendiente();
        if (pendiente) router.push(pendiente as any);
        return;
      }
      case 'ninguna':
        // Tap con la app cerrada (T-304): sólo con sesión, fuera de auth y con
        // el router ya andando; sin sesión no se navega y la respuesta queda
        // sin atender hasta que haya cuenta.
        if (!isLoading && currentUser && !inAuth) {
          atenderRespuestaDeArranque(destino => router.push(destino as any));
        }
        return;
    }
  }, [currentUser, isLoading, segments, entryGate]);

  /**
   * **Links sin sesión.** Con sesión, expo-router abre la pantalla del link (filtrada por
   * `app/+native-intent.tsx`) y la pantalla lo procesa. Sin sesión, el guard redirige al
   * login: el link queda pendiente y se abre al entrar (rama de arriba). Qué queda
   * pendiente se decide cuando el link LLEGA, no cuando cambia la sesión (T-094).
   */
  useEnlacesEntrantes();

  return null;
}

/*
 * El splash nativo se mantiene hasta que React monta, y se esconde apenas
 * montó para dejar correr el splash ANIMADO. Los dos son negros, así que el
 * cambio de uno al otro no se ve. Sin esto, Expo esconde el nativo por su
 * cuenta antes de tiempo y aparece un frame de la app antes de la animación.
 */
SplashScreen.preventAutoHideAsync().catch(() => {
  // Si falla, la app arranca igual: se pierde la animación, no la app.
});

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [splashListo, setSplashListo] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
  }, []);

  // T-137: la barra de tres botones de Android, si no, no hereda el tema
  // (ver `androidNavigationBar.ts`). No-op en iOS.
  useEffect(() => {
    const scheme = colorScheme === 'dark' ? 'dark' : 'light';
    void syncAndroidNavigationBar(Colors[scheme].bg, scheme);
  }, [colorScheme]);

  // GestureHandlerRootView: los gestos (deslizar para archivar) NO funcionan
  // sin esta raíz, y fallan EN SILENCIO — el swipe simplemente no responde.
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <SafeAreaProvider>
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <AuthGuard />
      {/*
        Envuelve al Stack y no a la app entera: adentro del ThemeProvider la
        pantalla de recuperación puede leer el tema, y `AuthGuard` —que no
        dibuja nada— queda afuera para que un error de render no se lleve la
        hidratación de la sesión con él.

        Los textos van ya traducidos: el límite de error no puede llamar a
        `t()` (ver `ErrorBoundary`).
      */}
      <ErrorBoundary
        textos={{
          title: t('error.boundary_title'),
          body: t('error.boundary_body'),
          retry: t('error.retry'),
          exportar: t('error.export_diagnostics'),
        }}
        onExport={() => {
          void exportarDiagnostico({
            dialogTitle: t('error.export_diagnostics'),
            error: t('error.export_error'),
          });
        }}
      >
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="auth/index" options={{ headerShown: false }} />
        <Stack.Screen name="auth/verify" options={{ headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="groups/[id]"  options={{ headerShown: false }} />
        {/* Modales a pantalla completa (PO 2026-10-11): la hoja de iOS dejaba ver
            la pantalla de atrás asomando arriba. Se cierran con la X. */}
        <Stack.Screen name="groups/new"   options={{ presentation: 'fullScreenModal', headerShown: false }} />
        <Stack.Screen name="groups/join"  options={{ presentation: 'fullScreenModal', headerShown: false }} />
        <Stack.Screen name="personal/movimientos" options={{ headerShown: false }} />
        <Stack.Screen name="personal/recurrentes" options={{ headerShown: false }} />
        <Stack.Screen name="expense/new"  options={{ presentation: 'fullScreenModal', headerShown: false }} />
        <Stack.Screen name="expense/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="settle/new"   options={{ presentation: 'fullScreenModal', headerShown: false }} />
        <Stack.Screen name="contact/add"   options={{ presentation: 'fullScreenModal', headerShown: false }} />
        <Stack.Screen name="debug/identity" options={{ presentation: 'fullScreenModal', headerShown: false }} />
        <Stack.Screen name="debug/relay"    options={{ presentation: 'fullScreenModal', headerShown: false }} />
      </Stack>
      </ErrorBoundary>
      {/* Después del splash animado: el viaje no puede correr tapado por él. */}
      {splashListo && <NovedadesOverlay />}
      <StatusBar style={colorScheme === 'dark' ? 'light' : 'dark'} />
      {!splashListo && <AnimatedSplash onDone={() => setSplashListo(true)} />}
      {/*
        T-147 (rediseño, evidencia de campo del PO): ya NO hay host global del
        captcha acá. El widget (`TurnstileWidget`) se monta INLINE, únicamente
        dentro de `app/auth/verify.tsx` — la única pantalla donde el captcha
        puede aparecer. Sin host global, el sync de fondo nunca tiene a quién
        pedirle un token (ya lo garantizaba `permitirCaptcha=false`, ahora
        también por construcción: no existe fuera de esa pantalla).
      */}
    </ThemeProvider>
    </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/** T-385: si la app se cerró con la oferta sin contestar, reaparece al arrancar. */
import React from 'react';
import { render, waitFor } from '@testing-library/react-native';

import RootLayout from '@/app/_layout';
import { ofrecerFusionPendiente } from '@/src/screens/auth/fusionDeInvitado';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => {
  function Stack() { return null; }
  Stack.Screen = function Screen() { return null; };
  return { Stack, useRouter: () => ({ replace: jest.fn(), push: jest.fn() }), useSegments: () => ['(tabs)'] };
});
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: async () => {}, hideAsync: async () => {},
}));
jest.mock('react-native-screens', () => ({ enableFreeze: jest.fn() }));
jest.mock('@/src/screens/auth/fusionDeInvitado', () => ({ ofrecerFusionPendiente: jest.fn() }));
jest.mock('@/src/components/AnimatedSplash', () => ({ AnimatedSplash: () => null }));
jest.mock('@/src/components/NovedadesOverlay', () => ({ NovedadesOverlay: () => null }));
jest.mock('@/src/utils/secureStorage', () => ({
  ...jest.requireActual('@/src/utils/secureStorage'),
  bootstrapSecureStorage: jest.fn(async () => {}),
  consumirAvisoDatosPerdidos: () => false,
}));
jest.mock('@/src/sync/sesion/aparatoClonado', () => ({ verificarAparato: async () => {} }));
jest.mock('@/src/store/session', () => ({
  rehydrateForActiveUser: jest.fn(), subscribeSessionRehydrate: () => () => {},
}));
jest.mock('@/src/store/flushOnBackground', () => ({ registrarVaciadoEnBackground: () => () => {} }));
jest.mock('@/src/services/reintentoDeBorrado', () => ({ iniciarReintentoDeBorrado: () => () => {} }));
jest.mock('@/src/services/cacheDeArchivos', () => ({ limpiarCacheDeArchivos: jest.fn() }));
jest.mock('@/src/services/cuentasBorradas', () => ({ purgarCuentasBorradas: jest.fn() }));
jest.mock('@/src/services/notifications', () => ({ installNotificationHandler: jest.fn() }));
jest.mock('@/src/services/notificacionTap', () => ({
  onNotificationTap: () => () => {}, atenderRespuestaDeArranque: jest.fn(),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({ iniciarPush: () => () => {} }));
jest.mock('@/src/services/globalErrorHandler', () => ({ installGlobalErrorHandler: jest.fn() }));
jest.mock('@/src/services/androidNavigationBar', () => ({ syncAndroidNavigationBar: async () => {} }));
jest.mock('@/src/services/exportDiagnostico', () => ({ exportarDiagnostico: jest.fn() }));
jest.mock('@/src/hooks/useEnlacesEntrantes', () => ({ useEnlacesEntrantes: jest.fn() }));

it('el arranque vuelve a ofrecer la fusión pendiente', async () => {
  render(<RootLayout />);
  await waitFor(() => expect(ofrecerFusionPendiente).toHaveBeenCalledTimes(1));
});

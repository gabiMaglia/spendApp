/** T-300 · el canal de Android se crea antes de pedir el token y nunca rompe. */
import { Platform } from 'react-native';

const mockNotif = {
  setNotificationChannelAsync: jest.fn(),
  AndroidImportance: { HIGH: 4 },
};
let mockModulo: typeof mockNotif | null = mockNotif;
jest.mock('@/src/services/nativoNotificaciones', () => ({ cargarNotificaciones: () => mockModulo }));
jest.mock('@/src/i18n', () => ({ __esModule: true, default: { t: (k: string) => k } }));

import { asegurarCanalAndroid, CANAL_PUSH_ID } from '../canalAndroid';

const so = Platform.OS;
beforeEach(() => {
  mockNotif.setNotificationChannelAsync.mockReset();
  mockModulo = mockNotif;
  Platform.OS = 'android';
});
afterAll(() => { Platform.OS = so; });

describe('asegurarCanalAndroid', () => {
  it('crea el canal con id estable, nombre traducido e importancia alta', async () => {
    await asegurarCanalAndroid();
    expect(mockNotif.setNotificationChannelAsync).toHaveBeenCalledWith(CANAL_PUSH_ID, {
      name: 'notifications.channel_name',
      importance: 4,
    });
  });
  it('en iOS no hace nada', async () => {
    Platform.OS = 'ios';
    await asegurarCanalAndroid();
    expect(mockNotif.setNotificationChannelAsync).not.toHaveBeenCalled();
  });
  it('sin módulo nativo no lanza', async () => {
    mockModulo = null;
    await expect(asegurarCanalAndroid()).resolves.toBeUndefined();
  });
  it('si el sistema rechaza, no lanza', async () => {
    mockNotif.setNotificationChannelAsync.mockRejectedValue(new Error('x'));
    await expect(asegurarCanalAndroid()).resolves.toBeUndefined();
  });
});

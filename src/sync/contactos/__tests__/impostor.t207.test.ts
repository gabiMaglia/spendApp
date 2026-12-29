/**
 * T-207: quien tiene mi código de contacto puede mandarme una tarjeta diciendo
 * ser otra persona. No tiene que poder cambiarle el nombre a un contacto ni
 * quedarse con las claves de los grupos que comparto con esa persona.
 */
import { ANA, INVITADO, entrar, quedanDeContactos, reiniciarTelefonos, tomar } from '@/src/test-utils/dosTelefonosDeContacto';
import {
  CARLA, anaRecibe, anaTieneGrupoCon, clavesDe, nombreDe, persona, registro, saleLaClave, sinFirma, tarjetaDe,
} from '@/src/test-utils/tarjetaDeContacto';
import { savePeer } from '@/src/sync/contactos/contactChannel';
import { useUserStore } from '@/src/store/userStore';

jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  jest.requireActual<typeof import('@/src/test-utils/buzonDeContacto')>('@/src/test-utils/buzonDeContacto').buzonDeContacto());
jest.mock('@/src/sync/confianza/deviceKeys', () =>
  jest.requireActual<typeof import('@/src/test-utils/registroDeClaves')>('@/src/test-utils/registroDeClaves').registroDeClaves());
jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  scheduleNotificationAsync: async () => 'id',
}));
jest.mock('@/src/screens/auth/directorio', () => ({ probarOtroProveedor: async () => false }));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: async () => {} }));
jest.mock('@/src/services/push/bajaDePush', () => ({ bajarPushEnLaColaDeSesion: () => {} }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  startRelay: async () => {},
  reiniciarSyncPorCambioDeCuenta: () => {},
  schedulePublish: () => {},
  publishNow: async () => ({ ok: true }),
}));

const PEDRO = persona('100000000000000000005', 'Pedro');

beforeEach(() => {
  reiniciarTelefonos();
  registro.red = true;
  registro.claves = { [CARLA]: ['ee'.repeat(32)] };
  registro.consultas.length = 0;
});

/** Pedro, con su teléfono y sus claves, firma una tarjeta a nombre de Carla. */
const deImpostor = (name = 'Carla') => tarjetaDe({ ...PEDRO, id: CARLA, name });

describe('T-207 · la primera tarjeta de alguien no alcanza para creerle', () => {
  it.each([['firmada con su propia clave', false], ['sin firma', true]])(
    'impostor con la tarjeta %s: no recibe la clave de un grupo que ya existe', async (_n, vieja) => {
      await anaTieneGrupoCon(CARLA);
      const card = deImpostor();
      await anaRecibe(vieja ? sinFirma(card) : card);
      expect(await saleLaClave(CARLA)).toBe(false);
    });

  it('impostor que copia la identidad pública de la verdadera Carla: tampoco', async () => {
    await anaTieneGrupoCon(CARLA);
    await anaRecibe({ ...deImpostor(), identityPublicKey: 'ee'.repeat(32) });
    expect(await saleLaClave(CARLA)).toBe(false);
  });

  it.each([['firmada', false], ['sin firma', true]])('%s: no le cambia el nombre a alguien que ya conocía del grupo', async (_n, vieja) => {
    await anaTieneGrupoCon(CARLA);
    useUserStore.getState().addOrUpdateUser(persona(CARLA, 'Carla'));
    const card = deImpostor('Otro nombre');
    await anaRecibe(vieja ? sinFirma(card) : card);
    expect(nombreDe(CARLA)).toBe('Carla');
  });
});

describe('T-207 · un contacto que ya tengo', () => {
  beforeEach(async () => {
    const real = tarjetaDe(persona(CARLA, 'Carla'));
    tomar('ana');
    useUserStore.getState().addOrUpdateUser(persona(CARLA, 'Carla'));
    savePeer(CARLA, { secret: real.contactSecret, wrapPublicKey: 'aa'.repeat(32), identityPublicKey: 'ee'.repeat(32) });
  });

  it.each([['firmada', false], ['sin firma', true]])('una tarjeta %s con otras claves no toca nombre ni claves', async (_n, vieja) => {
    const card = deImpostor('Otro nombre');
    await anaRecibe(vieja ? sinFirma(card) : card);
    expect(nombreDe(CARLA)).toBe('Carla');
    expect(clavesDe(CARLA)).toBe('aa'.repeat(32));
  });
});

it('control: el contacto hecho por link sigue recibiendo grupos', async () => {
  registro.claves[INVITADO.id] = [];
  await quedanDeContactos();
  tomar('ana');
  expect(clavesDe(INVITADO.id)).toBeTruthy();
  entrar(ANA);
});

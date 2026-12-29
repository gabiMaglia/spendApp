/**
 * T-207, defecto 2 de QA: un impostor llegó antes que la persona real. La
 * tarjeta de ella viaja una sola vez, así que no se puede tirar: ni porque el
 * registro no contestó, ni porque sea invitada o tenga la app vieja.
 */
import { ANA, GOOGLE, grupo, reiniciarTelefonos, tomar } from '@/src/test-utils/dosTelefonosDeContacto';
import {
  CARLA, anaRecibe, anaTieneGrupoCon, clavesDe, nombreDe, otraClave, persona, registro, saleLaClave, sinFirma,
  tarjetaDe, tarjetaDeOtroTelefono,
} from '@/src/test-utils/tarjetaDeContacto';
import { estadosFinales } from '@/src/services/estadoFinalDeBorrado';
import { useGroupStore } from '@/src/store/groupStore';
import { syncedNow } from '@/src/utils/syncedClock';
import { deriveContactTopic, getPeer, savePeer, type ContactCard } from '@/src/sync/contactos/contactChannel';
import { confiarEnContacto } from '@/src/sync/contactos/contactPeers';
import { volverAComprobar } from '@/src/sync/contactos/comprobarTarjeta';
import { firmarTarjeta } from '@/src/sync/contactos/tarjetaFirmada';
import { ensureIdentity } from '@/src/store/identityStore';

jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  jest.requireActual<typeof import('@/src/test-utils/buzonDeContacto')>('@/src/test-utils/buzonDeContacto').buzonDeContacto());
jest.mock('@/src/sync/confianza/deviceKeys', () =>
  jest.requireActual<typeof import('@/src/test-utils/registroDeClaves')>('@/src/test-utils/registroDeClaves').registroDeClaves());
const mockTrabajos: { ejecutar: () => Promise<string> }[] = [];
jest.mock('@/src/sync/motor/relayQueue', () => ({
  ...jest.requireActual<object>('@/src/sync/motor/relayQueue'),
  encolar: (t: { ejecutar: () => Promise<string> }) => { mockTrabajos.push(t); },
}));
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

let impostor: ContactCard;
let real: ContactCard;

beforeEach(async () => {
  reiniciarTelefonos();
  registro.red = true;
  registro.claves = {};
  mockTrabajos.length = 0;
  await anaTieneGrupoCon(CARLA);
  impostor = tarjetaDe({ ...GOOGLE, id: CARLA, name: 'Falsa' });
  real = tarjetaDeOtroTelefono(persona(CARLA, 'Carla'));
});
const anotarReal = () => { registro.claves[CARLA] = [real.identityPublicKey]; };

it.each([['sin firma', true], ['firmado', false]])(
  'A1: impostor %s primero, la real llega con el registro caído: al volver, gana la real', async (_n, vieja) => {
    await anaRecibe(vieja ? sinFirma(impostor) : impostor);
    registro.red = false;
    await anaRecibe(real);
    expect(await volverAComprobar(CARLA)).toBe('sin_respuesta');
    expect(await saleLaClave(CARLA)).toBe(false);

    registro.red = true;
    anotarReal();
    expect(await volverAComprobar(CARLA)).toBe('si');
    expect(clavesDe(CARLA)).toBe(real.wrapPublicKey);
    expect(getPeer(CARLA)?.secret).toBe(real.contactSecret);
    expect(nombreDe(CARLA)).toBe('Carla');
    expect(await saleLaClave(CARLA)).toBe(true);
  });

it.each([['invitada', false], ['con la app vieja', true]])(
  'A2: la real es %s: se sabe que hay dos, y no se puede confiar a ciegas', async (_n, vieja) => {
    await anaRecibe(impostor);
    await anaRecibe(vieja ? sinFirma(real) : real);
    expect(await volverAComprobar(CARLA)).toBe('varios');
    expect(confiarEnContacto(CARLA)).toBe(false);
    expect(await saleLaClave(CARLA)).toBe(false);

    // El QR de Carla lo resuelve, y no queda rastro del otro.
    savePeer(CARLA, { secret: real.contactSecret, wrapPublicKey: real.wrapPublicKey, identityPublicKey: real.identityPublicKey });
    expect(await volverAComprobar(CARLA)).toBe('si');
    expect(clavesDe(CARLA)).toBe(real.wrapPublicKey);
    expect(getPeer(CARLA)?.otras).toBeUndefined();
  });

it('la misma tarjeta repetida no cuenta como dos teléfonos', async () => {
  await anaRecibe(real, real, sinFirma(real));
  expect(await volverAComprobar(CARLA)).toBe('sin_prueba');
  expect(confiarEnContacto(CARLA)).toBe(true);
});

it('quien copió las claves de Carla con otro buzón no se queda con sus entregas', async () => {
  await anaRecibe({ ...sinFirma(real), contactSecret: 'ab'.repeat(32) });
  registro.red = false;
  await anaRecibe(real);
  registro.red = true;
  anotarReal();
  expect(await volverAComprobar(CARLA)).toBe('si');
  expect(getPeer(CARLA)?.secret).toBe(real.contactSecret);
});

it('una lluvia de tarjetas falsas no deja afuera a la real', async () => {
  const falsas = Array.from({ length: 12 }, () => ({
    ...sinFirma(impostor), wrapPublicKey: otraClave(), identityPublicKey: otraClave(),
  }));
  await anaRecibe(...falsas);
  registro.red = false;
  await anaRecibe(real);
  expect(getPeer(CARLA)?.otras!.length).toBeLessThanOrEqual(4);
  registro.red = true;
  anotarReal();
  expect(await volverAComprobar(CARLA)).toBe('si');
  expect(clavesDe(CARLA)).toBe(real.wrapPublicKey);
});

it('D: al llegar la tarjeta comprobada, los grupos en común salen en el momento', async () => {
  await anaRecibe(real);
  expect(await saleLaClave(CARLA)).toBe(false);
  mockTrabajos.length = 0;
  anotarReal();
  await anaRecibe(real);
  expect(mockTrabajos).toHaveLength(1);
  expect(await mockTrabajos[0]!.ejecutar()).toBe('hecho');
  // Ya estaba: otra tarjeta suya no vuelve a repartir.
  mockTrabajos.length = 0;
  await anaRecibe(firmarTarjeta({ ...sinFirma(real), name: 'Carla B' }, (tarjetaDe(persona(CARLA, 'Carla')), ensureIdentity().privateKey)));
  expect(mockTrabajos).toHaveLength(0);
});

/** T-398: al borrar la cuenta se purga lo que dejé en su buzón; la clave de los grupos se repone. */
describe('borrar mi cuenta con Carla sin confirmar', () => {
  const repuestas = async () => {
    tomar('ana');
    const { finales } = await estadosFinales(ANA.id, 'Borrada');
    return finales[await deriveContactTopic(real.contactSecret)] ?? [];
  };

  it.each([['recién sumada', () => syncedNow()], ['sumada hace meses', () => 1]])(
    '%s: no se le repone, y si la confirmo antes de borrar sí', async (_n, cuando) => {
      await anaRecibe(real);
      useGroupStore.getState().updateGroup('grupo-2', {
        miembros: { ...grupo().miembros, [CARLA]: { estado: 'in', at: cuando() } },
      });
      expect(await repuestas()).toHaveLength(0);
      confiarEnContacto(CARLA);
      expect(await repuestas()).toHaveLength(1);
    });
});

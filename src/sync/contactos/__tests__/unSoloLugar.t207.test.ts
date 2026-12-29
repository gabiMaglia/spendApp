/**
 * T-207, 2ª vuelta de QA: cada rama que guardaba una tarjeta rearmaba el
 * registro a mano y se olvidaba campos. Ahora todo cambio pasa por `aplicar`.
 */
import { ANA, GOOGLE, reiniciarTelefonos, tomar } from '@/src/test-utils/dosTelefonosDeContacto';
import {
  CARLA, anaRecibe, anaTieneGrupoCon, nombreDe, otraClave, persona, registro, saleLaClave, sinFirma, tarjetaDeOtroTelefono,
} from '@/src/test-utils/tarjetaDeContacto';
import { cardYaEnviada, getPeer, marcarCardEnviada, savePeer, savePeerFromCard, type ContactCard } from '@/src/sync/contactos/contactChannel';
import { confiarEnContacto, restaurarPeers, type Candidata, type PeerInfo } from '@/src/sync/contactos/contactPeers';
import { volverAComprobar } from '@/src/sync/contactos/comprobarTarjeta';
import { firmarTarjeta } from '@/src/sync/contactos/tarjetaFirmada';
import { ensureIdentity } from '@/src/store/identityStore';
import { useUserStore } from '@/src/store/userStore';
import { mergeContactPeers } from '@/src/store/fusion/registros';
import { kContactPeers } from '@/src/store/fusion/ranuras';
import { createSecureStorage } from '@/src/utils/secureStorage';

jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  jest.requireActual<typeof import('@/src/test-utils/buzonDeContacto')>('@/src/test-utils/buzonDeContacto').buzonDeContacto());
jest.mock('@/src/sync/confianza/deviceKeys', () =>
  jest.requireActual<typeof import('@/src/test-utils/registroDeClaves')>('@/src/test-utils/registroDeClaves').registroDeClaves());
jest.mock('@/src/sync/motor/relayQueue', () => ({
  ...jest.requireActual<object>('@/src/sync/motor/relayQueue'), encolar: () => {},
}));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {}, getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }), scheduleNotificationAsync: async () => 'id',
}));
jest.mock('@/src/screens/auth/directorio', () => ({ probarOtroProveedor: async () => false }));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: async () => {} }));
jest.mock('@/src/services/push/bajaDePush', () => ({ bajarPushEnLaColaDeSesion: () => {} }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  startRelay: async () => {}, reiniciarSyncPorCambioDeCuenta: () => {}, schedulePublish: () => {},
  publishNow: async () => ({ ok: true }),
}));

let impostor: ContactCard;
let claveDelImpostor: string;
let real: ContactCard;

beforeEach(async () => {
  reiniciarTelefonos();
  registro.red = true;
  registro.claves = {};
  await anaTieneGrupoCon(CARLA);
  impostor = tarjetaDeOtroTelefono({ ...GOOGLE, id: CARLA, name: 'Falsa' });
  claveDelImpostor = ensureIdentity().privateKey;
  real = tarjetaDeOtroTelefono(persona(CARLA, 'Carla'));
});
const refirmar = (c: ContactCard, cambio: object) => firmarTarjeta({ ...sinFirma(c), ...cambio }, claveDelImpostor);
const sin = (c: ContactCard, ...campos: string[]) =>
  Object.fromEntries(Object.entries(sinFirma(c)).filter(([k]) => !campos.includes(k))) as unknown as ContactCard;

describe('el impostor llegó primero y manda otra tarjeta', () => {
  it.each<[string, () => ContactCard]>([
    ['firmada, con una clave de envoltura inválida', () => refirmar(impostor, { wrapPublicKey: 'x' })],
    ['firmada, sin clave de envoltura', () => refirmar(impostor, { wrapPublicKey: undefined })],
    ['sin firma ni clave de envoltura', () => sin(impostor, 'wrapPublicKey')],
    ['sin firma ni claves', () => sin(impostor, 'wrapPublicKey', 'identityPublicKey')],
    ['firmada, con otro buzón', () => refirmar(impostor, { contactSecret: 'ab'.repeat(32) })],
    ['la misma', () => impostor],
  ])('%s: la de la persona real sigue guardada y no se confía a ciegas', async (_n, otra) => {
    await anaRecibe(impostor);
    await anaRecibe(real);
    await anaRecibe(otra());

    expect(getPeer(CARLA)?.otras?.map(o => o.wrapPublicKey)).toEqual([real.wrapPublicKey]);
    expect(confiarEnContacto(CARLA)).toBe(false);
    expect(await saleLaClave(CARLA)).toBe(false);

    registro.claves[CARLA] = [real.identityPublicKey];
    expect(await volverAComprobar(CARLA)).toBe('si');
    expect(getPeer(CARLA)).toMatchObject({ secret: real.contactSecret, wrapPublicKey: real.wrapPublicKey });
  });
});

it.each([
  ['sin clave de envoltura', ['wrapPublicKey']],
  ['sin ninguna clave', ['wrapPublicKey', 'identityPublicKey']],
])('el impostor llegó primero con una tarjeta %s: la real no se pierde ni hereda su buzón', async (_n, faltan) => {
  await anaRecibe(sin(impostor, ...faltan));
  registro.red = false;
  await anaRecibe(real);
  registro.red = true;
  registro.claves[CARLA] = [real.identityPublicKey];
  expect(await volverAComprobar(CARLA)).toBe('si');
  expect(getPeer(CARLA)).toMatchObject({
    secret: real.contactSecret, wrapPublicKey: real.wrapPublicKey, identityPublicKey: real.identityPublicKey,
  });
  expect(nombreDe(CARLA)).toBe('Carla');
});

it('la fecha en que se confirmó sobrevive a sus tarjetas siguientes y a volver a escanear su QR', async () => {
  await anaRecibe(real);
  expect(confiarEnContacto(CARLA)).toBe(true);
  const cuando = getPeer(CARLA)!.comprobadoEl;
  expect(cuando).toEqual(expect.any(Number));
  await anaRecibe(real);
  savePeer(CARLA, { secret: real.contactSecret, wrapPublicKey: real.wrapPublicKey, identityPublicKey: real.identityPublicKey });
  expect(getPeer(CARLA)?.comprobadoEl).toBe(cuando);
});

describe('ningún camino pierde un campo', () => {
  const K = (n: number) => String(n).repeat(64);
  const candidata = (n: number, mas: Partial<Candidata> = {}): Candidata => ({
    secret: K(n), wrapPublicKey: K(n), identityPublicKey: K(n), porComprobar: 'sin_prueba', firmada: true, ...mas,
  });
  const guardados: [string, PeerInfo][] = [
    ['dos teléfonos', { ...candidata(1), otras: [candidata(2)], comprobadoEl: 7 }],
    ['dos teléfonos, el primero sin firma', { ...candidata(1, { firmada: undefined }), otras: [candidata(2)], comprobadoEl: 7 }],
    ['dos teléfonos, el primero incompleto', { ...candidata(1, { wrapPublicKey: undefined }), otras: [candidata(2)], comprobadoEl: 7 }],
  ];
  const llegan: [string, Candidata][] = [1, 2, 3].flatMap(n => [true, undefined].flatMap(firmada =>
    (['sin_prueba', 'sin_respuesta', 'no_coincide'] as const).flatMap(porComprobar =>
      ([[], ['wrapPublicKey'], ['identityPublicKey'], ['wrapPublicKey', 'identityPublicKey']] as const).map(faltan => {
        const c = candidata(n, { firmada, porComprobar });
        faltan.forEach(k => { delete c[k]; });
        return [`${n} ${firmada ? 'firmada' : 'sin firma'} ${porComprobar} sin [${faltan.join()}]`, c] as [string, Candidata];
      }))));

  it.each(guardados)('con %s, una tarjeta sin comprobar no borra a nadie', (_n, previo) => {
    tomar('ana');
    for (const [nombre, tarjeta] of llegan) {
      restaurarPeers({ [CARLA]: previo }, {});
      savePeerFromCard(CARLA, tarjeta);
      const p = getPeer(CARLA)!;
      const estan = [p, ...(p.otras ?? [])].map(c => c.identityPublicKey);
      expect([nombre, estan]).toEqual([nombre, expect.arrayContaining([K(1), K(2)])]);
      expect([nombre, !!p.porComprobar, p.comprobadoEl, confiarEnContacto(CARLA)]).toEqual([nombre, true, 7, false]);
    }
  });

  it('a un contacto confiable no lo cambia ninguna', () => {
    tomar('ana');
    const { porComprobar: _p, ...confiable } = candidata(1);
    const previo: PeerInfo = { ...confiable, comprobadoEl: 7 };
    for (const [nombre, tarjeta] of llegan) {
      restaurarPeers({ [CARLA]: previo }, {});
      savePeerFromCard(CARLA, tarjeta);
      expect([nombre, getPeer(CARLA)]).toEqual([nombre, previo]);
    }
  });

  it('al fusionar cuentas tampoco se pierde ni se mezcla nada', () => {
    const storage = createSecureStorage('users');
    for (const [, destino] of guardados) for (const [nombre, tarjeta] of llegan) {
      storage.set(kContactPeers('origen'), JSON.stringify({ [CARLA]: tarjeta }));
      storage.set(kContactPeers('destino'), JSON.stringify({ [CARLA]: destino }));
      mergeContactPeers('origen', 'destino');
      const p = (JSON.parse(storage.getString(kContactPeers('destino'))!) as Record<string, PeerInfo>)[CARLA]!;
      const todas = [p, ...(p.otras ?? [])];
      expect([nombre, todas.map(c => c.identityPublicKey)]).toEqual([nombre, expect.arrayContaining([K(1), K(2)])]);
      expect([nombre, p.comprobadoEl]).toEqual([nombre, 7]);
      for (const c of todas) expect([nombre, c.wrapPublicKey ?? c.identityPublicKey]).toEqual([nombre, c.identityPublicKey]);
    }
  });
});

describe('casos sueltos de cómo se combina', () => {
  const K = (n: number) => String(n).repeat(64);
  const c = (n: number, mas: Partial<Candidata> = {}): Candidata => ({
    secret: K(n), wrapPublicKey: K(n), identityPublicKey: K(n), porComprobar: 'sin_prueba', ...mas,
  });
  beforeEach(() => tomar('ana'));

  it('la que ocupa el lugar de otra no hereda nada de ella', () => {
    const falsa = (n: number) => c(n, { firmada: true, porComprobar: 'no_coincide', perfil: { name: 'Falsa' } });
    restaurarPeers({ [CARLA]: { ...falsa(1), otras: [2, 3, 4, 5].map(falsa) } }, {});
    savePeerFromCard(CARLA, c(6));
    const { otras, ...principal } = getPeer(CARLA)!;
    expect(principal).toEqual(c(6));
    expect(otras).toHaveLength(4);
  });

  it('la misma persona con la app vieja y después al día no cuenta como dos', () => {
    savePeerFromCard(CARLA, { secret: K(1), porComprobar: 'sin_prueba' });
    savePeerFromCard(CARLA, c(1, { firmada: true }));
    expect(getPeer(CARLA)?.otras).toBeUndefined();
    expect(confiarEnContacto(CARLA)).toBe(true);
    expect(getPeer(CARLA)).toMatchObject({ wrapPublicKey: K(1), firmada: true });
  });

  it('la fusión suma todas las candidatas de la otra cuenta', () => {
    const storage = createSecureStorage('users');
    storage.set(kContactPeers('origen'), JSON.stringify({ [CARLA]: { ...c(2), otras: [c(3)] } }));
    storage.set(kContactPeers('destino'), JSON.stringify({ [CARLA]: c(1) }));
    mergeContactPeers('origen', 'destino');
    const p = (JSON.parse(storage.getString(kContactPeers('destino'))!) as Record<string, PeerInfo>)[CARLA]!;
    expect([p, ...p.otras!].map(x => x.identityPublicKey)).toEqual([K(1), K(2), K(3)]);
  });
});

it('una tarjeta firmada a la que le falta una clave no se guarda', async () => {
  await anaRecibe(refirmar(impostor, { wrapPublicKey: undefined }));
  tomar('ana');
  expect(getPeer(CARLA)).toBeUndefined();
});

it.each<[string, object]>([
  ['la clave de envoltura no es hex', { wrapPublicKey: 'zz'.repeat(32) }],
  ['la identidad es corta', { identityPublicKey: 'ab' }],
  ['el buzón no es texto', { contactSecret: { a: 1 } }],
  ['el nombre no es texto', { name: { a: 1 } }],
  ['la foto no es texto', { avatar: 7 }],
])('una tarjeta dañada no deja nada guardado: %s', async (_n, cambio) => {
  await anaRecibe({ ...sinFirma(real), ...cambio } as ContactCard);
  tomar('ana');
  expect(getPeer(CARLA)).toBeUndefined();
  expect(useUserStore.getState().getUserById(CARLA)).toBeUndefined();
});

it('al saberse que el buzón era otro, mi tarjeta vuelve a salir', async () => {
  await anaRecibe(impostor);
  marcarCardEnviada(CARLA, 'huella');
  await anaRecibe(impostor);
  expect(cardYaEnviada(CARLA, 'huella')).toBe(true);
  registro.claves[CARLA] = [real.identityPublicKey];
  await anaRecibe(real);
  expect(cardYaEnviada(CARLA, 'huella')).toBe(false);
  expect(ANA.id).toBeDefined();
});

it('mientras no se sepa cuál es, mi tarjeta no vuelve a salir; al confirmar, sí', () => {
  tomar('ana');
  const c = (n: number, mas: Partial<Candidata>): Candidata => ({
    secret: String(n).repeat(64), wrapPublicKey: String(n).repeat(64), identityPublicKey: String(n).repeat(64), ...mas,
  });
  const falsa = (n: number) => c(n, { firmada: true, porComprobar: 'no_coincide' });
  restaurarPeers({ [CARLA]: { ...falsa(1), otras: [2, 3, 4, 5].map(falsa) } }, { [CARLA]: 'huella' });
  savePeerFromCard(CARLA, c(6, { porComprobar: 'sin_prueba' }));
  expect(getPeer(CARLA)?.secret).toBe('6'.repeat(64));
  expect(cardYaEnviada(CARLA, 'huella')).toBe(true);
  savePeerFromCard(CARLA, c(6, { firmada: true }));
  expect(cardYaEnviada(CARLA, 'huella')).toBe(false);
});

it('quien copió la identidad de Carla no se queda con el lugar', async () => {
  await anaRecibe({ ...sinFirma(real), wrapPublicKey: otraClave(), contactSecret: 'cd'.repeat(32) });
  registro.red = false;
  await anaRecibe(real);
  registro.red = true;
  registro.claves[CARLA] = [real.identityPublicKey];
  expect(await volverAComprobar(CARLA)).toBe('si');
  expect(getPeer(CARLA)?.wrapPublicKey).toBe(real.wrapPublicKey);
});

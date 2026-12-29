/**
 * T-207: qué pasa con cada persona, según cómo la tenía guardada y qué manda.
 * Primero quien ACTUALIZA: a los contactos que ya funcionan no les cambia nada.
 */
import {
  ANA, GOOGLE, INVITADO, anaInvitaContacto, buzon, entrar, pedir, reiniciarTelefonos, tomar, vuelta,
} from '@/src/test-utils/dosTelefonosDeContacto';
import {
  CARLA, anaRecibe, anaTieneGrupoCon, clavesDe, nombreDe, otraClave, persona, registro, saleLaClave, sinFirma, tarjetaDe,
} from '@/src/test-utils/tarjetaDeContacto';
import {
  cardFingerprint, deriveContactTopic, getPeer, savePeer, savePeerFromCard, type ContactCard,
} from '@/src/sync/contactos/contactChannel';
import { confiarEnContacto } from '@/src/sync/contactos/contactPeers';
import { volverAComprobar } from '@/src/sync/contactos/comprobarTarjeta';
import { repartirClavesA } from '@/src/sync/contactos/motorDeContactos';
import { publishContactClaim } from '@/src/sync/contactos/contactInviteEngine';
import { firmarTarjeta } from '@/src/sync/contactos/tarjetaFirmada';
import { mergeContactPeers } from '@/src/store/fusion/registros';
import { ensureIdentity, ensureWrapKeypair, saveContactInvite } from '@/src/store/identityStore';
import { createContactInvite } from '@/src/sync/contactos/contactInvite';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { useUserStore } from '@/src/store/userStore';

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

const carla = persona(CARLA, 'Carla');

beforeEach(() => {
  reiniciarTelefonos();
  registro.red = true;
  registro.claves = {};
  registro.consultas.length = 0;
  mockTrabajos.length = 0;
});

/** La tarjeta real de Carla, con su teléfono anotado en su cuenta. */
function deCarla(cambios: Partial<ContactCard> = {}): ContactCard {
  const card = tarjetaDe(carla);
  registro.claves[CARLA] = [card.identityPublicKey];
  const { firma: _f, ...resto } = card;
  return firmarTarjeta({ ...resto, ...cambios }, ensureIdentity().privateKey);
}
const clavesDeCard = (c: ContactCard) => ({
  secret: c.contactSecret, wrapPublicKey: c.wrapPublicKey, identityPublicKey: c.identityPublicKey,
});
const estado = (id: string) => getPeer(id)?.porComprobar;
/** El teléfono de un extraño, con sus propias claves, diciendo ser Carla. */
const deExtrano = () => tarjetaDe({ ...GOOGLE, id: CARLA, name: 'Impostor' });

describe('quien ACTUALIZA con contactos ya guardados', () => {
  /** Ana ya tenía a Carla desde una versión anterior: el registro viejo, sin campos nuevos. */
  async function yaLaTenia(card: ContactCard) {
    await anaTieneGrupoCon(CARLA);
    useUserStore.getState().addOrUpdateUser(carla);
    savePeer(CARLA, clavesDeCard(card));
  }

  it('con claves: le sigue saliendo la clave, sin preguntar nada', async () => {
    await yaLaTenia(deCarla());
    expect(await saleLaClave(CARLA)).toBe(true);
    expect(registro.consultas).toEqual([]);
  });

  it('con claves y app vieja: el nombre nuevo llega sin firma, igual que antes', async () => {
    const card = deCarla({ name: 'Carla B' });
    await yaLaTenia(card);
    await anaRecibe(sinFirma(card));
    expect(nombreDe(CARLA)).toBe('Carla B');
    expect(await saleLaClave(CARLA)).toBe(true);
  });

  it('cuando su app ya firma, una tarjeta sin firma no le cambia nada', async () => {
    const card = deCarla();
    await yaLaTenia(card);
    await anaRecibe(card);
    await anaRecibe(sinFirma({ ...card, name: 'Otro' }));
    expect(nombreDe(CARLA)).toBe('Carla');
    expect(await saleLaClave(CARLA)).toBe(true);
  });

  it('sin firma y sin claves no le cambia el nombre a nadie', async () => {
    const card = deCarla();
    await yaLaTenia(card);
    const { wrapPublicKey: _w, identityPublicKey: _i, ...pelada } = sinFirma({ ...card, name: 'Otro' });
    await anaRecibe(pelada as ContactCard);
    expect(nombreDe(CARLA)).toBe('Carla');
  });

  it('con el código viejo, sin claves: al actualizar Carla se completa solo', async () => {
    const card = deCarla();
    await anaTieneGrupoCon(CARLA);
    savePeer(CARLA, { secret: card.contactSecret });
    await anaRecibe(card);
    expect(await saleLaClave(CARLA)).toBe(true);
  });

  it('invitado con claves: sigue igual, aunque no figure en el registro', async () => {
    const card = tarjetaDe(INVITADO);
    await anaTieneGrupoCon(INVITADO.id);
    useUserStore.getState().addOrUpdateUser(INVITADO);
    savePeer(INVITADO.id, clavesDeCard(card));
    await anaRecibe(card);
    expect(estado(INVITADO.id)).toBeUndefined();
    expect(await saleLaClave(INVITADO.id)).toBe(true);
  });

  it.each([['reinstaló', false], ['tiene un segundo teléfono', true]])(
    'Carla %s: llega el nombre, y las claves guardadas no se pisan', async (_n, conserva) => {
      const vieja = { secret: 'ab'.repeat(32), wrapPublicKey: otraClave(), identityPublicKey: otraClave() };
      const card = deCarla({ name: 'Carla B' });
      if (conserva) registro.claves[CARLA]!.push(vieja.identityPublicKey);
      await anaTieneGrupoCon(CARLA);
      useUserStore.getState().addOrUpdateUser(carla);
      savePeer(CARLA, vieja);
      await anaRecibe(card);
      expect(nombreDe(CARLA)).toBe('Carla B');
      expect(clavesDe(CARLA)).toBe(vieja.wrapPublicKey);
      expect(await saleLaClave(CARLA)).toBe(true);
    });

  it('contacto que borré: un impostor no lo trae de vuelta', async () => {
    await yaLaTenia(deCarla());
    useUserStore.getState().removeUser(CARLA);
    const falsa = deExtrano();
    await anaRecibe({ ...falsa, wrapPublicKey: otraClave() }, sinFirma({ ...falsa, identityPublicKey: otraClave() }));
    expect(useUserStore.getState().getUserById(CARLA)?.isDeleted).toBe(true);
  });

  it('la tarjeta firmada sale una vez para todos', () => {
    const card = deCarla();
    expect(cardFingerprint(card)).not.toBe(cardFingerprint(sinFirma(card)));
    expect(cardFingerprint(card)).toBe(cardFingerprint(deCarla({ sentAt: 1 })));
  });
});

describe('contacto nuevo', () => {
  it('con cuenta anotada: queda comprobado solo', async () => {
    await anaTieneGrupoCon(CARLA);
    await anaRecibe(deCarla());
    expect(estado(CARLA)).toBeUndefined();
    expect(await saleLaClave(CARLA)).toBe(true);
  });

  it('con la tarjeta alterada en el camino: no se toma', async () => {
    await anaRecibe({ ...deCarla(), name: 'Otro' });
    expect(getPeer(CARLA)).toBeUndefined();
    expect(nombreDe(CARLA)).toBeUndefined();
  });

  it.each([
    ['invitado', () => tarjetaDe(INVITADO), INVITADO.id],
    ['app vieja', () => sinFirma(deCarla()), CARLA],
  ])('%s: queda como contacto, espera a la persona y después le sale', async (_n, armar, id) => {
    await anaTieneGrupoCon(id);
    await anaRecibe(armar());
    expect(nombreDe(id)).toBeTruthy();
    expect(estado(id)).toBe('sin_prueba');
    expect(await saleLaClave(id)).toBe(false);
    confiarEnContacto(id);
    expect(await saleLaClave(id)).toBe(true);
  });

  it('app vieja que después actualiza: se comprueba sola', async () => {
    const card = deCarla();
    await anaTieneGrupoCon(CARLA);
    await anaRecibe(sinFirma(card));
    await anaRecibe(card);
    expect(estado(CARLA)).toBeUndefined();
  });

  it('teléfono que no es de la cuenta: se distingue de «no se pudo comprobar»', async () => {
    registro.claves[CARLA] = [otraClave()];
    await anaRecibe(deExtrano());
    expect(estado(CARLA)).toBe('no_coincide');
  });

  it('invitado que enlaza su cuenta: el contacto nuevo se comprueba solo', async () => {
    await anaRecibe(tarjetaDe(INVITADO));
    const card = tarjetaDe(GOOGLE);
    registro.claves[GOOGLE.id] = [card.identityPublicKey];
    await anaRecibe(card);
    expect(estado(GOOGLE.id)).toBeUndefined();
  });

  it('el que ocupó el lugar de Carla lo pierde cuando llega Carla', async () => {
    await anaTieneGrupoCon(CARLA);
    registro.red = false;
    await anaRecibe(deExtrano());
    expect(estado(CARLA)).toBe('sin_respuesta');
    registro.red = true;
    // Carla, desde otro teléfono que el del impostor.
    const real = firmarTarjeta({
      ...sinFirma(tarjetaDe(carla)), wrapPublicKey: 'cd'.repeat(32), contactSecret: 'ef'.repeat(32),
    }, ensureIdentity().privateKey);
    registro.claves[CARLA] = [real.identityPublicKey];
    await anaRecibe(real);
    expect(getPeer(CARLA)).toEqual({ ...clavesDeCard(real), firmada: true, comprobadoEl: expect.any(Number) });
  });
});

describe('sin red al agregarlo', () => {
  beforeEach(async () => {
    await anaTieneGrupoCon(CARLA);
    const card = deCarla();
    registro.red = false;
    await anaRecibe(card);
  });

  it('la clave espera, y sale sola cuando el servidor contesta', async () => {
    repartirClavesA(CARLA);
    expect(mockTrabajos).toHaveLength(1);
    expect(await mockTrabajos[0]!.ejecutar()).toBe('reintentar');
    expect(estado(CARLA)).toBe('sin_respuesta');
    registro.red = true;
    expect(await mockTrabajos[0]!.ejecutar()).toBe('reintentar');
    expect(await mockTrabajos[0]!.ejecutar()).toBe('hecho');
  });

  it('si el servidor dice que no es, deja de intentar y queda dicho', async () => {
    registro.red = true;
    registro.claves[CARLA] = [otraClave()];
    repartirClavesA(CARLA);
    expect(await mockTrabajos[0]!.ejecutar()).toBe('descartar');
    expect(estado(CARLA)).toBe('no_coincide');
    registro.red = false;
    expect(await volverAComprobar(CARLA)).toBe('no_coincide');
    expect(estado(CARLA)).toBe('no_coincide');
  });
});

it('un buzón lleno de tarjetas no dispara consultas sin fin', async () => {
  const cards = Array.from({ length: 30 }, (_, i) => tarjetaDe(persona(`20000000000000000${i + 100}`, `N${i}`)));
  await anaRecibe(...cards);
  expect(registro.consultas).toHaveLength(20);
  registro.consultas.length = 0;
  registro.red = false;
  await anaRecibe(...cards.slice(0, 5).map((c, i) => ({ ...c, userId: `30000000000000000${i + 100}` })).map(c =>
    firmarTarjeta(sinFirma(c), (tomar('inv'), ensureIdentity().privateKey))));
  expect(registro.consultas).toHaveLength(1);
});

it('link de contacto: quien lo abre diciendo ser Carla queda sin comprobar', async () => {
  registro.claves[CARLA] = [otraClave()];
  const inv = anaInvitaContacto();
  await pedir(async () => { tarjetaDe({ ...carla }); return publishContactClaim(inv, 'd-inv'); });
  tomar('ana');
  await vuelta();
  expect(estado(CARLA)).toBe('no_coincide');
  expect(buzon.sobres.get(await deriveContactTopic(getPeer(CARLA)!.secret))).toBeUndefined();
});

it('link de contacto: si quien lo mandó dice ser Carla, también queda sin comprobar', async () => {
  registro.claves[CARLA] = [otraClave()];
  tomar('ana');
  entrar(persona(CARLA, 'Carla'));
  const inv = createContactInvite('Carla', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  saveContactInvite(inv);
  await pedir(() => publishContactClaim(inv, 'd-inv'));
  tomar('ana'); await vuelta();
  tomar('inv'); await vuelta();
  expect(estado(CARLA)).toBe('no_coincide');
});

describe('enlazar mis cuentas conserva qué contactos comprobé', () => {
  const claves = (x: string) => ({ secret: x.repeat(32), wrapPublicKey: x.repeat(32), identityPublicKey: x.repeat(32) });
  const guardar = (uid: string, p: object) =>
    createSecureStorage('users').set(`contact_peers_v1::u:${uid}`, JSON.stringify({ [CARLA]: p }));

  it.each([
    ['sólo el origen lo comprobó', { ...claves('aa'), porComprobar: 'sin_prueba' }, claves('bb'),
      { ...claves('bb'), comprobadoEl: expect.any(Number) }],
    ['sólo el destino lo comprobó', claves('aa'), { ...claves('bb'), porComprobar: 'sin_prueba' }, claves('aa')],
    ['el destino no tenía claves', { secret: 'cc' }, { ...claves('bb'), porComprobar: 'sin_prueba' },
      { ...claves('bb'), secret: 'cc', porComprobar: 'sin_prueba' }],
    ['ninguno lo comprobó, y son teléfonos distintos', { ...claves('aa'), porComprobar: 'sin_prueba' },
      { ...claves('bb'), porComprobar: 'sin_prueba' },
      { ...claves('aa'), porComprobar: 'sin_prueba', otras: [{ ...claves('bb'), porComprobar: 'sin_prueba' }] }],
    ['los dos confiaban y el origen lo comprobó hace poco', { ...claves('aa'), comprobadoEl: 5 }, { ...claves('aa'), comprobadoEl: 9 },
      { ...claves('aa'), comprobadoEl: 9 }],
    ['los dos confiaban y sólo el origen tiene fecha', claves('aa'), { ...claves('aa'), comprobadoEl: 9 },
      { ...claves('aa'), comprobadoEl: 9 }],
    ['el destino no lo tenía', undefined, { ...claves('bb'), firmada: true }, { ...claves('bb'), firmada: true }],
  ])('%s', (_n, destino, origen, queda) => {
    guardar('origen', origen);
    if (destino) guardar(ANA.id, destino);
    mergeContactPeers('origen', ANA.id);
    expect(getPeer(CARLA)).toEqual(queda);
  });
});

it('una tarjeta con una sola clave distinta no completa la otra', () => {
  savePeer(CARLA, { secret: 'ab', identityPublicKey: 'aa'.repeat(32) });
  savePeerFromCard(CARLA, { secret: 'cd', identityPublicKey: 'bb'.repeat(32), wrapPublicKey: 'bb'.repeat(32) });
  expect(clavesDe(CARLA)).toBeUndefined();
});

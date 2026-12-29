/** T-207 (PO 2026-12-29): un teléfono de la cuenta contradice al contacto en el que ya se confiaba. Se avisa. */
import {
  GOOGLE, anaInvitaContacto, entrar, pedir, reiniciarTelefonos, tomar, vuelta,
} from '@/src/test-utils/dosTelefonosDeContacto';
import {
  CARLA, anaRecibe, anaTieneGrupoCon, clavesDe, otraClave, persona, registro, saleLaClave, sinFirma, tarjetaDe,
  tarjetaDeOtroTelefono,
} from '@/src/test-utils/tarjetaDeContacto';
import { getPeer, savePeer, type ContactCard } from '@/src/sync/contactos/contactChannel';
import { createContactInvite } from '@/src/sync/contactos/contactInvite';
import { publishContactClaim } from '@/src/sync/contactos/contactInviteEngine';
import { ensureIdentity, ensureWrapKeypair, saveContactInvite } from '@/src/store/identityStore';
import { useNoticeInboxStore } from '@/src/store/noticeInboxStore';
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

const carla = persona(CARLA, 'Carla');
const guardada = { secret: 'ab'.repeat(32), wrapPublicKey: otraClave(), identityPublicKey: otraClave() };

beforeEach(() => {
  reiniciarTelefonos();
  registro.red = true;
  registro.claves = {};
  useNoticeInboxStore.setState({ items: [] });
});

function deCarla(): ContactCard {
  const card = tarjetaDe(carla);
  registro.claves[CARLA] = [card.identityPublicKey];
  return card;
}
/** Ana confía en Carla con las claves de `p`. */
async function anaConfiaEn(p: typeof guardada) {
  await anaTieneGrupoCon(CARLA);
  useUserStore.getState().addOrUpdateUser(carla);
  savePeer(CARLA, p);
}
const avisos = () => useNoticeInboxStore.getState().items.map(i => i.notice).filter(n => n.kind === 'contacto_cambio');

it('avisa una sola vez, y no toca las claves guardadas ni lo que se entrega', async () => {
  const card = deCarla();
  await anaConfiaEn(guardada);
  await anaRecibe(card);
  await anaRecibe(card);
  expect(avisos()).toEqual([{ kind: 'contacto_cambio', userId: CARLA, name: 'Carla' }]);
  expect(clavesDe(CARLA)).toBe(guardada.wrapPublicKey);
  expect(await saleLaClave(CARLA)).toBe(true);
});

it('un segundo teléfono de la misma cuenta es otro aviso', async () => {
  const uno = deCarla();
  const dos = tarjetaDeOtroTelefono(carla);
  registro.claves[CARLA]!.push(dos.identityPublicKey);
  await anaConfiaEn(guardada);
  await anaRecibe(uno, dos);
  expect(avisos()).toHaveLength(2);
});

it('las mismas claves no avisan', async () => {
  const card = deCarla();
  await anaConfiaEn({ secret: card.contactSecret, wrapPublicKey: card.wrapPublicKey, identityPublicKey: card.identityPublicKey });
  await anaRecibe(card);
  expect(avisos()).toEqual([]);
});

it.each([
  ['no es de la cuenta', () => { registro.claves[CARLA] = [otraClave()]; }, (c: ContactCard) => c],
  ['el servidor no contesta', () => { registro.red = false; }, (c: ContactCard) => c],
  ['no viene firmada', () => {}, sinFirma],
])('una tarjeta sin comprobar no avisa: %s', async (_n, preparar, armar) => {
  const card = deCarla();
  await anaConfiaEn(guardada);
  preparar();
  await anaRecibe(armar(card));
  expect(avisos()).toEqual([]);
});

it('si lo guardado estaba sin comprobar, la real lo reemplaza y no hay nada que avisar', async () => {
  registro.red = false;
  await anaRecibe(tarjetaDe({ ...GOOGLE, id: CARLA, name: 'Impostor' }));
  expect(getPeer(CARLA)?.porComprobar).toBe('sin_respuesta');
  registro.red = true;
  await anaRecibe(deCarla());
  expect(avisos()).toEqual([]);
});

it('también si la real llega por un link de contacto', async () => {
  const card = deCarla();
  await anaConfiaEn(guardada);
  const inv = anaInvitaContacto();
  await pedir(async () => { tarjetaDe(carla); return publishContactClaim(inv, 'd-inv'); });
  registro.claves[CARLA] = [card.identityPublicKey];
  tomar('ana');
  await vuelta();
  expect(avisos()).toEqual([{ kind: 'contacto_cambio', userId: CARLA, name: 'Carla' }]);
  expect(clavesDe(CARLA)).toBe(guardada.wrapPublicKey);
});

it('y si soy yo quien abre el link de la real', async () => {
  tomar('inv');
  entrar(carla);
  const inv = createContactInvite('Carla', ensureIdentity().publicKey, ensureWrapKeypair().publicKey);
  saveContactInvite(inv);
  registro.claves[CARLA] = [ensureIdentity().publicKey];
  await anaConfiaEn(guardada);
  await publishContactClaim(inv, 'd-ana');
  tomar('inv'); await vuelta();
  tomar('ana'); await vuelta();
  expect(avisos()).toEqual([{ kind: 'contacto_cambio', userId: CARLA, name: 'Carla' }]);
  expect(clavesDe(CARLA)).toBe(guardada.wrapPublicKey);
});

it('quien abre mi link haciéndose pasar por Carla no dispara el aviso', async () => {
  registro.claves[CARLA] = [otraClave()];
  await anaConfiaEn(guardada);
  const inv = anaInvitaContacto();
  await pedir(async () => { tarjetaDe(carla); return publishContactClaim(inv, 'd-inv'); });
  tomar('ana');
  await vuelta();
  expect(avisos()).toEqual([]);
  expect(clavesDe(CARLA)).toBe(guardada.wrapPublicKey);
});

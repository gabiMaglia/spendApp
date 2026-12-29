/**
 * T-207: tarjetas de contacto que llegan al buzón de Ana y el registro de
 * claves por cuenta. Cada test declara los `jest.mock` del buzón y de
 * `deviceKeys` (con `registroDeClaves`).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import {
  deriveContactTopic, ensureContactSecret, getPeer, myContactCard, sendGroupKey, type ContactCard,
} from '@/src/sync/contactos/contactChannel';
import { contactKey } from '@/src/sync/contactos/contactTopic';
import { sealEnvelope } from '@/src/sync/nucleo/envelopeCrypto';
import { toHex } from '@/src/sync/nucleo/hexBytes';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';
import { ANA, CLAVE, asentarMarcas, buzon, entrar, tomar } from './dosTelefonosDeContacto';

/** El registro de Supabase: cuenta → claves. Sin red, no contesta. */
export const registro = (jest.requireMock('@/src/sync/confianza/deviceKeys') as {
  __registro: { red: boolean; claves: Record<string, string[]>; consultas: string[] };
}).__registro;

export const CARLA = '100000000000000000009';
export const persona = (id: string, name: string): User => ({
  id, name, email: '', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
});

/** Toma el otro teléfono, entra como `quien` y arma su tarjeta. */
export function tarjetaDe(quien: User): ContactCard {
  tomar('inv');
  entrar(quien);
  return myContactCard()!;
}

/** Como `tarjetaDe`, desde un teléfono recién instalado: claves y buzón propios. */
export function tarjetaDeOtroTelefono(quien: User): ContactCard {
  tomar('inv');
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  return tarjetaDe(quien);
}

/** La que mandan la 1.0.10 y las anteriores. */
export function sinFirma(card: ContactCard): ContactCard {
  const { firma: _f, ...vieja } = card as ContactCard & { firma?: string };
  return vieja as ContactCard;
}

/** Otro teléfono de la misma persona: otras claves. */
export const otraClave = () => toHex(ed25519.getPublicKey(ed25519.utils.randomSecretKey()));

let seq = 1_000_000;
/** Deja la tarjeta en el buzón de Ana y Ana abre la app. */
export async function anaRecibe(...cards: ContactCard[]): Promise<void> {
  tomar('ana');
  const secreto = ensureContactSecret()!;
  const topic = await deriveContactTopic(secreto);
  const clave = await contactKey(secreto);
  const sobres = cards.map(c => ({ seq: ++seq, payload: sealEnvelope(clave, JSON.stringify(c)) }));
  buzon.sobres.set(topic, [...(buzon.sobres.get(topic) ?? []), ...sobres]);
  await drainContactsNow(async () => {});
}

/** Un grupo que Ana ya tiene, con esa persona adentro. */
export async function anaTieneGrupoCon(id: string): Promise<void> {
  tomar('ana');
  useGroupStore.getState().addGroup({
    id: 'grupo-2', name: 'Casa', memberIds: [ANA.id, id],
    miembros: { [ANA.id]: { estado: 'in', at: 1 }, [id]: { estado: 'in', at: 1 } },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
}

export const saleLaClave = (id: string) => sendGroupKey(id, { id: 'grupo-2', name: 'Casa' }, 'd-ana');
export const nombreDe = (id: string) => useUserStore.getState().getUserById(id)?.name;
export const clavesDe = (id: string) => getPeer(id)?.wrapPublicKey;

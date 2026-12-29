import { ed25519 } from '@noble/curves/ed25519.js';
import { fromHex, toHex, utf8Bytes } from '@/src/sync/nucleo/hexBytes';
import type { ContactCard } from './contactChannel';

/**
 * Firma de la tarjeta de contacto (T-207 · ADR-019).
 *
 * Prueba que quien la armó tiene la privada de `identityPublicKey`, y ata a esa
 * identidad todo lo demás: la clave a la que se le envuelven los grupos, el
 * buzón, el nombre y la foto. NO prueba que sea quien dice ser: eso sale de
 * comparar la identidad con el registro de la cuenta (`comprobarTarjeta.ts`).
 */
type SinFirma = Omit<ContactCard, 'firma'>;

function textoFirmado(c: SinFirma): Uint8Array {
  return utf8Bytes('hushsplit:tarjeta:v1|' + JSON.stringify([
    c.userId, c.name, c.avatar ?? null, c.contactSecret, c.wrapPublicKey, c.identityPublicKey, c.sentAt,
  ]));
}

export function firmarTarjeta(card: SinFirma, privateKey: string): ContactCard {
  return { ...card, firma: toHex(ed25519.sign(textoFirmado(card), fromHex(privateKey))) };
}

/** `ausente`: la mandó la 1.0.10 o una anterior. */
export function estadoDeFirma(card: ContactCard): 'valida' | 'ausente' | 'invalida' {
  if (card.firma === undefined) return 'ausente';
  try {
    return ed25519.verify(fromHex(card.firma), textoFirmado(card), fromHex(card.identityPublicKey))
      ? 'valida' : 'invalida';
  } catch {
    return 'invalida';
  }
}

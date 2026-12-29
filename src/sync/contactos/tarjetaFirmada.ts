import { ed25519 } from '@noble/curves/ed25519.js';
import { fromHex, toHex, utf8Bytes } from '@/src/sync/nucleo/hexBytes';
import type { ContactCard } from './contactChannel';
import { esWrapPublicKeyValida as esClave } from './contactPeers';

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

/**
 * ¿Trae lo que dice traer? Una clave mal formada no se guarda a medias: la
 * tarjeta entera se descarta. Sólo a una sin firma le pueden faltar las claves:
 * hubo versiones que no las mandaban.
 */
export function esTarjetaBienFormada(card: ContactCard): boolean {
  const texto = (v: unknown) => typeof v === 'string' && v !== '';
  const clave = (v: unknown) => (v ? esClave(v) : card.firma === undefined);
  return texto(card.userId) && texto(card.name) && texto(card.contactSecret)
    && (card.avatar == null || typeof card.avatar === 'string')
    && clave(card.wrapPublicKey) && clave(card.identityPublicKey);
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

import { useUserStore } from '@/src/store/userStore';
import { syncedNow } from '@/src/utils/syncedClock';
import type { ContactCard } from './contactChannel';
import { esWrapPublicKeyValida, getPeer, savePeerFromCard, type PeerInfo } from './contactPeers';
import { juzgarTarjeta, type Consulta } from './comprobarTarjeta';

/**
 * Una tarjeta que llegó a mi buzón (T-207: salió de `contactChannel.ts`). La
 * puede escribir cualquiera que tenga mi código, a nombre de cualquiera.
 *
 * `null` si no se tomó nada. `responder`: el buzón al que hay que devolverle la
 * nuestra, porque recién ahora tenemos sus claves. `comprobado`: recién ahora se
 * le pueden mandar los grupos.
 */
export async function recibirTarjeta(
  card: ContactCard, consultar: Consulta, sigoSiendoYo: () => boolean,
): Promise<{ responder?: string; comprobado: boolean } | null> {
  const juicio = await juzgarTarjeta(card, consultar);
  if (!juicio || !sigoSiendoYo()) return null;

  const comprobada = !juicio.porComprobar;
  const previo = getPeer(card.userId);
  const guardado = useUserStore.getState().getUserById(card.userId);
  const yaConfiaba = !!previo && !previo.porComprobar && !!(previo.wrapPublicKey || previo.identityPublicKey);

  if (!comprobada && yaConfiaba) {
    // Otras claves que las suyas, o sin firma cuando su app ya firma: se ignora.
    const lasSuyas = (!previo.wrapPublicKey || previo.wrapPublicKey === card.wrapPublicKey)
      && (!previo.identityPublicKey || previo.identityPublicKey === card.identityPublicKey);
    if (!lasSuyas || previo.firmada) return null;
  }

  // A quien ya conozco de un grupo no le cambia el nombre alguien sin comprobar.
  if (comprobada || yaConfiaba || !guardado || guardado.isDeleted) {
    useUserStore.getState().addOrUpdateUser({
      id: card.userId,
      name: card.name,
      // La tarjeta ya no trae email (T-093 / SEC H-1): se conserva el que ya
      // hubiera localmente en vez de pisarlo con vacío.
      email: guardado?.email ?? '',
      avatar: card.avatar,
      authProvider: 'google',
      createdAt: Date.now(),
      updatedAt: syncedNow(),
      isDeleted: false,
    });
  }

  // R3-3(a): una `wrapPublicKey` inválida NUNCA se guarda — se trata como si la
  // tarjeta no la trajera. Sin esto, quedaría persistida y envenenaría cada
  // intento futuro de mandarle la clave de un grupo.
  savePeerFromCard(card.userId, {
    secret: card.contactSecret,
    wrapPublicKey: esWrapPublicKeyValida(card.wrapPublicKey) ? card.wrapPublicKey : undefined,
    identityPublicKey: card.identityPublicKey,
    ...juicio,
    perfil: { name: card.name, avatar: card.avatar },
  });

  // Repara los contactos creados con una versión que no mandaba las claves: los
  // dos lados se completan solos. No hay ping-pong: sólo se responde cuando la
  // tarjeta trajo algo nuevo, así que a la segunda vuelta ya nadie responde.
  const ahora = getPeer(card.userId);
  const cambio = !!ahora?.wrapPublicKey && ahora.wrapPublicKey !== previo?.wrapPublicKey;
  const entregable = (p?: PeerInfo) => !!p?.wrapPublicKey && !p.porComprobar;
  return {
    ...(cambio ? { responder: card.contactSecret } : {}),
    comprobado: entregable(ahora) && !entregable(previo),
  };
}

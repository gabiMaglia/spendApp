import { Alert } from 'react-native';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';

import { useUserStore } from '@/src/store/userStore';
import { volverAComprobar } from '@/src/sync/contactos/comprobarTarjeta';
import type { Motivo } from '@/src/sync/contactos/candidatas';
import { confiarEnContacto, contactosPorComprobar } from '@/src/sync/contactos/contactPeers';
import { repartirClavesA } from '@/src/sync/contactos/motorDeContactos';

const MOTIVO: Record<Motivo, string> = {
  sin_respuesta: 'contact.unverified.sin_respuesta',
  sin_prueba: 'contact.unverified.sin_prueba',
  no_coincide: 'contact.unverified.no_coincide',
  varios: 'contact.unverified.varios',
};

const nombreDe = (id: string) => useUserStore.getState().getUserById(id)?.name ?? '';

/**
 * T-207: no se pudo comprobar que este contacto sea quien dice. Prueba una vez
 * más y, si sigue sin poder, decide la persona: escanear su QR o confiar igual.
 */
export async function preguntarPorContacto(t: TFunction, userId: string): Promise<void> {
  const r = await volverAComprobar(userId);
  if (r === 'si') { repartirClavesA(userId); return; }

  const name = nombreDe(userId);
  // Con más de un teléfono diciendo ser esta persona, confiar sería elegir a ciegas.
  const unoSolo = !contactosPorComprobar()[userId]?.otras;
  const motivo = t(MOTIVO[r], { name });
  Alert.alert(
    t('contact.unverified.title', { name }),
    unoSolo ? `${motivo}\n\n${t('contact.unverified.trust_note')}` : motivo,
    [
      { text: t('contact.unverified.later'), style: 'cancel' },
      ...(unoSolo ? [{
        text: t('contact.unverified.trust'),
        style: r === 'no_coincide' ? 'destructive' as const : 'default' as const,
        // Si llegó otra tarjeta con el cartel abierto, se vuelve a preguntar.
        onPress: () => { if (confiarEnContacto(userId)) repartirClavesA(userId); else void preguntarPorContacto(t, userId); },
      }] : []),
      { text: t('contact.unverified.scan'), onPress: () => router.push('/contact/add?mode=scan' as never) },
    ],
  );
}

/** Al sumar gente a un grupo. Con varios sin comprobar no se encadenan carteles: están en el grupo. */
export function avisarSinComprobar(t: TFunction, ids: string[]): void {
  const pendientes = contactosPorComprobar();
  const faltan = ids.filter(id => pendientes[id]);
  if (faltan.length === 0) return;
  if (faltan.length === 1) { void preguntarPorContacto(t, faltan[0]!); return; }
  Alert.alert(
    t('contact.unverified.many_title'),
    t('contact.unverified.many_body', { names: faltan.map(nombreDe).join(', ') }),
    [{ text: 'OK' }],
  );
}

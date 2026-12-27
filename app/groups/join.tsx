import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';

import { Radius, Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { hapticConfirmar, hapticExito } from '@/src/utils/haptics';
import { inviteFromParams, isInviteExpired } from '@/src/sync/invitaciones/groupInvite';
import { publishClaim, processInvite } from '@/src/sync/invitaciones/inviteEngine';
import { miBajaEn } from '@/src/sync/invitaciones/miBaja';
import { deviceId, drainNow, startRelay } from '@/src/sync/motor/relayEngine';
import { bajaAlCanjear, joinYaUsado, listPendingJoins } from '@/src/store/identityStore';
import { esYo } from '@/src/store/identityAlias';
import { shortFingerprint } from '@/src/utils/keyFingerprint';
import { useColors } from '@/src/skins/useSkin';
import { useLiveValue } from '@/src/hooks/useLiveValue';
import { sinSesionDeSync } from '@/src/sync/sesion/sessionStatus';

/**
 * Pantalla que recibe el link de invitación (`hushsplit://groups/join?...`).
 *
 * Entrar a un grupo NO es instantáneo por diseño: hace falta que alguien que ya
 * está adentro entregue la clave, y esa persona puede tener la app cerrada. Por
 * eso la pantalla distingue dos finales buenos:
 *
 *  - **entré**: llegó la clave, ya se ve el grupo;
 *  - **quedó pedido**: el reclamo está publicado y espera. No es un error, y
 *    decirle "falló" al usuario lo haría reintentar para nada.
 *
 * El pedido queda persistido, así que se completa solo cuando el otro abra la
 * app — el usuario puede cerrar todo sin perder nada.
 */

/** Cuánto esperamos con la pantalla abierta antes de pasar a "quedó pedido". */
const ESPERA_MS = 25_000;
const REINTENTO_MS = 3_000;

type Estado = 'listo' | 'entrando' | 'entre' | 'esperando' | 'sin_enviar' | 'imposible';

export default function JoinGroupScreen() {
  const c = useColors();
  const { t } = useTranslation();

  const params = useLocalSearchParams();
  const currentUser = useAuthStore(s => s.currentUser);

  const invite = useMemo(() => inviteFromParams(params as Record<string, unknown>), [params]);
  // Se suscribe a la copia: el grupo puede llegar con la pantalla abierta.
  const copia = useGroupStore(s => (invite ? s.getById(invite.groupId) : undefined));
  const [estado, setEstado] = useState<Estado>('listo');
  const vivo = useRef(true);

  useEffect(() => () => { vivo.current = false; }, []);

  // T-316: si el motor lo manda con la pantalla abierta, pasa a «enviado».
  const salioDespues = useLiveValue(() =>
    listPendingJoins().some(i => i.token === invite?.token && Boolean(i.claimSentBy)));
  // Queda fijado: al confirmarse, el pendiente desaparece de la lista y sin esto
  // la pantalla volvería a decir que no salió.
  useEffect(() => {
    if (salioDespues) setEstado(e => (e === 'sin_enviar' ? 'esperando' : e));
  }, [salioDespues, estado]);

  const yaSoyMiembro = Boolean(
    invite && currentUser &&
    copia?.memberIds.some(esYo),
  );

  // T-354: ya entré con este link y no estoy (salí o me sacaron). Sin copia ni
  // clave, o con una baja posterior al canje; con clave y sin copia, está bajando.
  const linkGastado = Boolean(
    invite && joinYaUsado(invite.token) && (copia
      ? miBajaEn(copia) > bajaAlCanjear(invite.token)
      : !useGroupKeyStore.getState().getKey(invite.groupId)),
  );

  async function handleJoin() {
    if (!invite || estado !== 'listo') return;
    hapticConfirmar();
    setEstado('entrando');

    const enviado = await publishClaim(invite, deviceId());
    // Deja la app escuchando el buzón: si el otro contesta mientras miramos la
    // pantalla, entra por acá sin esperar al próximo sondeo.
    void startRelay();

    // T-316: si no salió no se puede decir «enviado». Lo reintenta el motor.
    if (!enviado) {
      const quedoGuardado = listPendingJoins().some(i => i.token === invite.token);
      if (vivo.current) setEstado(quedoGuardado ? 'sin_enviar' : 'imposible');
      return;
    }

    const limite = Date.now() + ESPERA_MS;
    while (vivo.current && Date.now() < limite) {
      const adoptados = await processInvite(invite, deviceId());
      if (adoptados.length > 0) {
        await drainNow(invite.groupId);
        if (!vivo.current) return;
        void startRelay(); // ahora sí, suscripción al grupo nuevo
        // Si la lectura falló no se dice que entró: se sigue esperando.
        if (useGroupStore.getState().getById(invite.groupId)?.memberIds.some(esYo)) {
          hapticExito();
          setEstado('entre');
          return;
        }
      }
      await new Promise(r => setTimeout(r, REINTENTO_MS));
    }

    if (vivo.current) setEstado('esperando');
  }

  function cerrar() {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  }

  const contenido = () => {
    if (!invite || estado === 'imposible') return mensaje('alert-circle-outline', c.semantic.error, t('join.invalid_title'), t('join.invalid_body'));
    if (isInviteExpired(invite)) return mensaje('time-outline', c.semantic.error, t('join.expired_title'), t('join.expired_body'));
    if (!currentUser) return mensaje('person-outline', c.textSecondary, t('join.need_login_title'), t('join.need_login_body'));

    if (estado === 'entre' || yaSoyMiembro) {
      return (
        <>
          {mensaje('checkmark-circle-outline', c.semantic.positive, t('join.joined_title'), t('join.joined_body', { group: invite.groupName }))}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.replace(`/groups/${invite.groupId}`)}
            style={[styles.cta, { backgroundColor: c.brand.primary }]}
          >
            <Text style={[Typography.bodyM, styles.ctaText, { color: c.textOnBrand }]}>{t('join.open_group')}</Text>
          </Pressable>
        </>
      );
    }

    if (estado === 'listo' && linkGastado) return mensaje('link-outline', c.textSecondary, t('join.used_title'), t('join.used_body'));

    if (estado === 'esperando' || estado === 'sin_enviar') {
      const enviadoYa = estado === 'esperando';
      // Sin sesión del buzón la causa no es (sólo) la conexión.
      const sinEnviarCuerpo = sinSesionDeSync()
        ? 'join.unsent_no_session_body'
        : 'join.unsent_body';
      const [titulo, cuerpo] = enviadoYa
        ? ['join.pending_title', 'join.pending_body']
        : ['join.unsent_title', sinEnviarCuerpo];
      return (
        <>
          {mensaje(enviadoYa ? 'hourglass-outline' : 'cloud-offline-outline', c.textSecondary, t(titulo), t(cuerpo))}
          <Pressable
            accessibilityRole="button"
            onPress={cerrar}
            style={[styles.cta, { backgroundColor: c.brand.primary }]}
          >
            <Text style={[Typography.bodyM, styles.ctaText, { color: c.textOnBrand }]}>{t('common.close')}</Text>
          </Pressable>
        </>
      );
    }

    return (
      <>
        <View style={[styles.icon, { backgroundColor: c.brand.primary + '1A' }]}>
          <Ionicons name="people-outline" size={32} color={c.brand.primary} />
        </View>
        <Text style={[Typography.h2, styles.centro, { color: c.text }]}>{invite.groupName}</Text>
        <Text style={[Typography.bodyS, styles.centro, { color: c.textSecondary }]}>
          {t('join.intro')}
        </Text>
        {invite.inviterFingerprint !== '' && (
          <Text style={[Typography.caption, styles.centro, { color: c.textSecondary }]}>
            {t('join.inviter_fingerprint', { fingerprint: shortFingerprint(invite.inviterFingerprint) })}
          </Text>
        )}

        <Pressable
          accessibilityRole="button"
          disabled={estado === 'entrando'}
          onPress={handleJoin}
          style={[styles.cta, { backgroundColor: c.brand.primary, opacity: estado === 'entrando' ? 0.6 : 1 }]}
        >
          {estado === 'entrando'
            ? <ActivityIndicator color={c.textOnBrand} />
            : <Text style={[Typography.bodyM, styles.ctaText, { color: c.textOnBrand }]}>{t('join.accept')}</Text>}
        </Pressable>

        {estado === 'entrando' && (
          <Text style={[Typography.caption, styles.centro, { color: c.textSecondary }]}>
            {t('join.waiting_key')}
          </Text>
        )}
      </>
    );
  };

  function mensaje(icon: keyof typeof Ionicons.glyphMap, color: string, titulo: string, cuerpo: string) {
    return (
      <>
        <View style={[styles.icon, { backgroundColor: color + '1A' }]}>
          <Ionicons name={icon} size={32} color={color} />
        </View>
        <Text style={[Typography.h3, styles.centro, { color: c.text }]}>{titulo}</Text>
        <Text style={[Typography.bodyS, styles.centro, { color: c.textSecondary }]}>{cuerpo}</Text>
      </>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: c.bg }]}>
      <View style={styles.header}>
        <Pressable onPress={cerrar} hitSlop={12} accessibilityRole="button" accessibilityLabel={t('common.close')}>
          <Ionicons name="close" size={24} color={c.text} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.body}>{contenido()}</ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe:    { flex: 1 },
  header:  { paddingHorizontal: Spacing.screenPad, height: 52, justifyContent: 'center' },
  body:    { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing[3], paddingHorizontal: Spacing[7] },
  icon:    { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  centro:  { textAlign: 'center' },
  cta:     {
    marginTop: Spacing[5], height: 52, paddingHorizontal: Spacing[7],
    borderRadius: Radius.lg, minWidth: 200,
    alignItems: 'center', justifyContent: 'center',
  },
  ctaText: { fontWeight: '700', fontSize: 15 },
});

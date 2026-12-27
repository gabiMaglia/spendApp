import React, { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Ionicons } from '@expo/vector-icons';

import { Radius, Spacing } from '@/src/constants/spacing';
import { Typography } from '@/src/constants/typography';
import { hapticConfirmar } from '@/src/utils/haptics';
import { useUnaSolaVez } from '@/src/hooks/useUnaSolaVez';
import { UserAvatar } from './UserAvatar';
import type { ExpenseComment } from '@/src/types/models';
import { mismaPersona } from '@/src/store/identityAlias';
import { useColors } from '@/src/skins/useSkin';
import { useBloqueoStore } from '@/src/store/bloqueoStore';
import { MAIL_SOPORTE } from '@/src/constants/legal';
import { mailDeDenuncia } from '@/src/utils/denuncia';
import { useFormatos } from '@/src/hooks/useFormatos';

const MAX_LENGTH = 500;

export type CommentThreadProps = {
  comments: ExpenseComment[];
  currentUserId: string;
  /** Nombre a mostrar para cada autor. */
  authorName: (userId: string) => string;
  /** `false` = no entró y el borrador se queda. */
  onAdd: (text: string) => boolean | void;
  onDelete: (commentId: string) => void;
  /** El campo tomó el foco: la pantalla lo lleva arriba del teclado. */
  onInputFocus?: () => void;
};

/**
 * Hilo de comentarios de un gasto.
 *
 * Sólo se puede borrar lo propio: un comentario ajeno es dato de otra persona,
 * y borrarlo desde acá se propagaría por el sync sin que se entere.
 *
 * Lo ajeno se puede **denunciar** (mail a soporte) y su autor **bloquear**
 * (oculta sus comentarios en este dispositivo) — T-235, Apple 1.2.
 */
export function CommentThread({
  comments, currentUserId, authorName, onAdd, onDelete, onInputFocus,
}: CommentThreadProps) {
  const { t } = useTranslation();
  const { formatDate } = useFormatos();
  const c = useColors();
  const [draft, setDraft] = useState('');
  const bloqueados = useBloqueoStore(s => s.bloqueados);
  const bloquear = useBloqueoStore(s => s.bloquear);
  const desbloquear = useBloqueoStore(s => s.desbloquear);

  const canSend = draft.trim().length > 0;

  // Escribir de nuevo lo vuelve a habilitar.
  const send = useUnaSolaVez(() => {
    if (!canSend) return false;
    hapticConfirmar();
    if (onAdd(draft.trim()) === false) return false;
    setDraft('');
    return true;
  }, canSend);

  function confirmDelete(comment: ExpenseComment) {
    Alert.alert(t('comments.delete_title'), t('comments.delete_body'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: () => onDelete(comment.id) },
    ]);
  }

  function denunciar(comment: ExpenseComment) {
    const url = mailDeDenuncia({
      autor: authorName(comment.authorId),
      autorId: comment.authorId,
      texto: comment.text,
      gastoId: comment.expenseId,
      asunto: t('comments.report_subject'),
      cuerpo: t('comments.report_body'),
    });
    // Sin app de mail no hay a dónde mandarla: se muestra la dirección.
    Linking.openURL(url).catch(() => {
      Alert.alert(t('comments.report_no_mail_title'), t('comments.report_no_mail_body', { email: MAIL_SOPORTE }));
    });
  }

  function confirmarBloqueo(comment: ExpenseComment) {
    const name = authorName(comment.authorId);
    Alert.alert(t('comments.block_title', { name }), t('comments.block_body'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('comments.block_confirm'), style: 'destructive', onPress: () => bloquear(comment.authorId) },
    ]);
  }

  function opciones(comment: ExpenseComment) {
    const name = authorName(comment.authorId);
    Alert.alert(name, undefined, [
      { text: t('comments.report'), onPress: () => denunciar(comment) },
      { text: t('comments.block', { name }), style: 'destructive', onPress: () => confirmarBloqueo(comment) },
      { text: t('common.cancel'), style: 'cancel' },
    ]);
  }

  return (
    <View style={styles.wrap}>
      <Text style={[Typography.label, { color: c.textSecondary }]}>
        {t('comments.title')}
      </Text>

      {comments.length === 0 ? (
        <Text style={[Typography.bodyS, { color: c.textTertiary }]}>
          {t('comments.empty')}
        </Text>
      ) : (
        <View style={styles.list}>
          {comments.map(comment => {
            const mine = mismaPersona(comment.authorId, currentUserId);
            const name = authorName(comment.authorId);
            if (!mine && bloqueados.includes(comment.authorId)) {
              return (
                <View key={comment.id} style={styles.row}>
                  <Ionicons name="eye-off-outline" size={16} color={c.textTertiary} />
                  <Text style={[Typography.bodyS, styles.oculto, { color: c.textTertiary }]}>
                    {t('comments.blocked_placeholder')}
                  </Text>
                  <Pressable accessibilityRole="button" onPress={() => desbloquear(comment.authorId)} hitSlop={10}>
                    <Text style={[Typography.bodyS, { color: c.brand.primary, fontWeight: '600' }]}>
                      {t('comments.unblock')}
                    </Text>
                  </Pressable>
                </View>
              );
            }
            return (
              <View key={comment.id} style={styles.row}>
                <UserAvatar userId={comment.authorId} name={name} size={28} />
                <View style={styles.bubbleWrap}>
                  <View style={styles.metaRow}>
                    <Text style={[Typography.bodyS, { color: c.text, fontWeight: '600' }]}>
                      {name}
                    </Text>
                    <Text style={[Typography.caption, { color: c.textTertiary }]}>
                      {formatDate(comment.createdAt, {
                        day: 'numeric', month: 'short',
                      })}
                    </Text>
                    {mine && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('comments.delete_title')}
                        onPress={() => confirmDelete(comment)}
                        hitSlop={15}
                        style={styles.deleteBtn}
                      >
                        <Ionicons name="trash-outline" size={14} color={c.textTertiary} />
                      </Pressable>
                    )}
                    {!mine && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('comments.more_options')}
                        onPress={() => opciones(comment)}
                        hitSlop={15}
                        style={styles.deleteBtn}
                      >
                        <Ionicons name="ellipsis-horizontal" size={16} color={c.textTertiary} />
                      </Pressable>
                    )}
                  </View>
                  <Text style={[Typography.bodyM, { color: c.text }]}>{comment.text}</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}

      <View style={[styles.composer, { backgroundColor: c.surface, borderColor: c.borderHair }]}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          onFocus={onInputFocus}
          placeholder={t('comments.placeholder')}
          placeholderTextColor={c.textTertiary}
          maxLength={MAX_LENGTH}
          multiline
          style={[Typography.bodyM, styles.input, { color: c.text }]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('comments.send')}
          accessibilityState={{ disabled: !canSend }}
          onPress={send}
          disabled={!canSend}
          // 30 × 18 + slop = 44; 7 a la izquierda para no pisar el campo (gap 8).
          hitSlop={{ top: 13, bottom: 13, left: 7, right: 7 }}
          style={styles.enviar}
        >
          <Ionicons
            name="send"
            size={18}
            color={canSend ? c.brand.primary : c.textDisabled}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:       { gap: Spacing[3] },
  list:       { gap: Spacing[3] },
  row:        { flexDirection: 'row', gap: Spacing[2], alignItems: 'flex-start' },
  bubbleWrap: { flex: 1, gap: 2 },
  metaRow:    { flexDirection: 'row', alignItems: 'center', gap: Spacing[2] },
  deleteBtn:  { marginLeft: 'auto' },
  oculto:     { flex: 1, fontStyle: 'italic' },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing[2],
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing[3],
    paddingVertical: Spacing[2],
  },
  input: { flex: 1, maxHeight: 120, padding: 0 },
  enviar: { width: 30, alignItems: 'center' },
});

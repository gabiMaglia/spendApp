import { Alert, Share } from 'react-native';
import { rechazaAltas } from '@/src/services/grupoCerrado';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { hapticConfirmar, hapticExito } from '@/src/utils/haptics';
import { formatMoney } from '@/src/constants/currencies';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { gruposParaDeudasAhora } from '@/src/store/gruposParaDeudas';
import { estaTraspasado } from '@/src/algorithms/libroDeDeudas';
import { createInvite, inviteToLink } from '@/src/sync/invitaciones/groupInvite';
import { ensureIdentity, saveInvite } from '@/src/store/identityStore';
import { startRelay } from '@/src/sync/motor/relayEngine';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { esYo, idCanonico } from '@/src/store/identityAlias';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { deudasDe, monedasConDeuda, tieneDeudaViva } from '@/src/algorithms/deudaViva';
import {
  cuentasPorPersona, deudasDeGrupo, type CuentasConPersona,
} from '@/src/screens/groupDetail/detalleDeGrupo';
import type { Group, User } from '@/src/types/models';

/**
 * Invitar por link, salir y expulsar: las acciones del detalle de grupo que
 * confirman con un `Alert`. T-223: salió de `app/groups/[id].tsx`.
 */
export function useAccionesDeGrupo({
  group, currentUser, getUserName,
}: {
  group: Group | undefined;
  currentUser: User | null;
  getUserName: (id: string) => string;
}) {
  const { t } = useTranslation();
  const ensureKey = useGroupKeyStore(st => st.ensureKey);

  /**
   * Las dos direcciones con cada persona, una línea por dirección (T-225, PO
   * 2026-09-29: «siempre avisando… a quién le debés y quién te debe»).
   */
  function lineasDeCuentas(cuentas: CuentasConPersona[]): string {
    const montos = (xs: CuentasConPersona['meDebe']) =>
      xs.map(m => formatMoney(m.amount, m.currency)).join(', ');
    return cuentas.flatMap(c => {
      const name = getUserName(c.userId);
      return [
        ...(c.meDebe.length > 0 ? [t('group_detail.debt_owes_you', { name, amounts: montos(c.meDebe) })] : []),
        ...(c.leDebo.length > 0 ? [t('group_detail.debt_you_owe', { name, amounts: montos(c.leDebo) })] : []),
      ];
    }).join('\n');
  }

  const conLineas = (cuerpo: string, lineas: string) => (lineas ? `${cuerpo}\n\n${lineas}` : cuerpo);

  async function handleShareInvite() {
    if (!group || !currentUser || rechazaAltas(group.id, currentUser.id, t)) return;
    hapticConfirmar();
    ensureKey(group.id);
    const identidad = ensureIdentity();
    const invite = createInvite(group.id, group.name, identidad.publicKey);
    saveInvite(invite);
    void startRelay();
    try {
      await Share.share({
        message: t('group_detail.invite_message', { group: group.name, link: inviteToLink(invite) }),
      });
    } catch { /* el usuario canceló el share sheet */ }
  }

  /**
   * El aviso que impide salir, o `null`. Lee los stores y no las props: se
   * vuelve a mirar al confirmar, cuando ya pudo llegar algo por sync.
   */
  function frenoDeSalida(groupId: string, yoId: string): (() => void) | null {
    const groups = gruposParaDeudasAhora();
    const actual = groups.find(g => g.id === groupId);
    if (!actual) return null;

    // T-311: su copia de este grupo es la que explica el saldo pendiente del
    // nuevo; salir la borraría. Se sale desde el grupo nuevo.
    if (estaTraspasado(actual, groups)) {
      const nuevo = groups.find(g => g.id === actual.supersededByGroupId)!;
      return () => Alert.alert(
        t('group_detail.leave_superseded_title'),
        t('group_detail.leave_superseded_body', { group: nuevo.name }),
        [{ text: t('common.cancel'), style: 'cancel' }],
      );
    }

    // T-228 (PO 2026-09-29): nadie sale con deuda viva, en ninguna dirección.
    const deudas = deudasDeGrupo(
      useExpenseStore.getState().expenses, usePaymentStore.getState().payments, actual, groups,
    );
    if (!tieneDeudaViva(deudas, yoId)) return null;

    const yo = idCanonico(yoId);
    const debo = deudasDe(deudas, yoId).some(d => d.deudor === yo);
    return () => Alert.alert(
      t('group_detail.leave_blocked_title'),
      conLineas(
        t('group_detail.leave_needs_settle', { currencies: monedasConDeuda(deudas, yoId).join(', ') }),
        lineasDeCuentas(cuentasPorPersona(deudas, yoId)),
      ),
      [
        { text: t('common.cancel'), style: 'cancel' },
        ...(debo
          ? [{ text: t('group_detail.settle_debts'), onPress: () => router.push(`/settle/new?groupId=${groupId}` as any) }]
          : []),
      ],
    );
  }

  function handleLeave() {
    if (!group || !currentUser) return;
    const freno = frenoDeSalida(group.id, currentUser.id);
    if (freno) { freno(); return; }

    Alert.alert(
      t('group_detail.leave_title'),
      t('group_detail.leave_body'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('group_detail.leave_confirm'),
          style: 'destructive',
          onPress: () => {
            // La deuda o el traspaso pueden haber llegado con el aviso abierto.
            const ahora = frenoDeSalida(group.id, currentUser.id);
            if (ahora) { ahora(); return; }
            // Por el servicio y no por `leaveGroup` suelto: hay un orden que
            // importa —publicar la salida, marcar, y recién ahí purgar la copia
            // local— y está explicado en `salirDelGrupo` (T-089).
            void salirDelGrupo(group.id, currentUser.id);
            router.back();
          },
        },
      ],
    );
  }

  /** El aviso que impide expulsar, o `null`. Lee los stores, como `frenoDeSalida`. */
  function frenoDeExpulsion(groupId: string, yoId: string, uid: string): (() => void) | null {
    const groups = gruposParaDeudasAhora();
    const actual = groups.find(g => g.id === groupId);
    if (!actual) return null;
    const deudas = deudasDeGrupo(
      useExpenseStore.getState().expenses, usePaymentStore.getState().payments, actual, groups,
    );
    // T-228: con deuda viva no se expulsa; se muestra cuánto y con quién.
    if (!tieneDeudaViva(deudas, uid)) return null;
    const conmigo = cuentasPorPersona(deudas, yoId).filter(c => c.userId === idCanonico(uid));
    return () => Alert.alert(
      t('group_detail.expel_blocked_title', { name: getUserName(uid) }),
      conLineas(
        t('group_detail.expel_blocked_body', { currencies: monedasConDeuda(deudas, uid).join(', ') }),
        lineasDeCuentas(conmigo),
      ),
      [{ text: t('common.cancel'), style: 'cancel' }],
    );
  }

  /**
   * Expulsar (T-182). Sólo el creador la ve, y nunca sobre sí mismo — las dos
   * condiciones se chequean acá Y de nuevo adentro de `expulsar()`.
   */
  function handleExpel(uid: string) {
    if (!group || !currentUser || !esYo(group.createdById) || uid === group.createdById) return;
    // En uno traspasado no hay deuda que lo frene y seguiría en el nuevo (T-380).
    if (rechazaAltas(group.id, currentUser.id, t)) return;
    const freno = frenoDeExpulsion(group.id, currentUser.id, uid);
    if (freno) { freno(); return; }

    const nombre = getUserName(uid);
    Alert.alert(
      t('group_detail.expel_title', { name: nombre }),
      t('group_detail.expel_body', { name: nombre }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('group_detail.expel_confirm'),
          style: 'destructive',
          onPress: () => {
            // El traspaso o una deuda pueden haber llegado con el aviso abierto.
            if (rechazaAltas(group.id, currentUser.id, t)) return;
            const ahora = frenoDeExpulsion(group.id, currentUser.id, uid);
            if (ahora) { ahora(); return; }
            if (expulsar(group.id, uid) === 'ok') hapticExito();
          },
        },
      ],
    );
  }

  return { handleShareInvite, handleLeave, handleExpel };
}

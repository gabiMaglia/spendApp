import { Alert, AppState } from 'react-native';
import i18n from '@/src/i18n';
import { useAuthStore } from '@/src/store/authStore';
import { readJournal } from '@/src/store/deleteJournal';
import { hayEstadoPorReponer } from '@/src/store/estadoPorReponer';
import { resumePendingDeletion } from './deleteAccount';

/** Sin librería de conectividad: con la app abierta se insiste cada tanto. */
export const CADA_MS = 60_000;

const hayTrabajo = () => !!readJournal() || hayEstadoPorReponer();

/**
 * T-314: lo que quedó pendiente de un borrado de cuenta se reintenta solo: al
 * abrir, al volver al frente y mientras la app esté abierta (ahí se entera de
 * que volvió la red). Sin diario ni nada por reponer no toca la red.
 */
export function iniciarReintentoDeBorrado(): () => void {
  let sinAlmacenDicho = false;   // se reintenta cada minuto: se dice una vez
  const intentar = () => {
    void resumePendingDeletion().then(r => {
      if (!r?.aviso) return;
      if (r.aviso === 'sin_almacen') {
        if (!sinAlmacenDicho) Alert.alert(i18n.t('account_delete.row'), i18n.t('account_delete.sin_almacen'));
        sinAlmacenDicho = true;
        return;
      }
      if (r.aviso === 'sin_limpiar') {
        Alert.alert(i18n.t('account_delete.row'), i18n.t('account_delete.sin_limpiar'));
        return;
      }
      // Claves literales: el guard de claves muertas las busca así.
      const texto = r.aviso === 'cancelado' ? i18n.t('account_delete.cancelado') : i18n.t('account_delete.abandonado');
      // Sin «tu cuenta»: cuando se abandona puede haber otra persona adentro.
      const titulo = r.aviso === 'cancelado' ? i18n.t('account_delete.title') : i18n.t('account_delete.row');
      Alert.alert(titulo, texto);
    }).catch(() => {});
  };
  // Quien vuelve a entrar se entera en el momento, no a los 60 s.
  const bajaDeSesion = useAuthStore.subscribe((s, previo) => {
    if (s.currentUser && s.currentUser.id !== previo.currentUser?.id && hayTrabajo()) intentar();
  });
  intentar();
  const appState = AppState.addEventListener('change', estado => {
    if (estado === 'active') intentar();
  });
  const reloj = setInterval(() => {
    if (AppState.currentState !== 'background' && hayTrabajo()) intentar();
  }, CADA_MS);
  return () => { clearInterval(reloj); appState.remove(); bajaDeSesion(); };
}

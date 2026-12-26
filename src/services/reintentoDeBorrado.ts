import { AppState } from 'react-native';
import { readJournal } from '@/src/store/deleteJournal';
import { resumePendingDeletion } from './deleteAccount';

/** Sin librería de conectividad: con la app abierta se insiste cada tanto. */
export const CADA_MS = 60_000;

/**
 * T-314: lo que quedó pendiente de un borrado de cuenta se reintenta solo: al
 * abrir, al volver al frente y mientras la app esté abierta (ahí se entera de
 * que volvió la red). Sin diario no toca la red.
 */
export function iniciarReintentoDeBorrado(): () => void {
  const intentar = () => { void resumePendingDeletion().catch(() => {}); };
  intentar();
  const appState = AppState.addEventListener('change', estado => {
    if (estado === 'active') intentar();
  });
  const reloj = setInterval(() => {
    if (AppState.currentState !== 'background' && readJournal()) intentar();
  }, CADA_MS);
  return () => { clearInterval(reloj); appState.remove(); };
}

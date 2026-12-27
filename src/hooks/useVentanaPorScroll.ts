import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { useActivityPagination } from '@/src/screens/activity/hooks/useActivityPagination';

/** Cuántas pantallas antes del final se pide la tanda siguiente. */
const MARGEN_EN_PANTALLAS = 1.5;

/**
 * Lista dentro de un `ScrollView`: monta una tanda y suma otra al acercarse al
 * final. La ventana vive en la pantalla, así que volver atrás la encuentra igual.
 */
export function useVentanaPorScroll<T>(items: T[], resetKey: string) {
  const { visibles, restantes, verMas } = useActivityPagination(items, resetKey);

  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    const resto = contentSize.height - contentOffset.y - layoutMeasurement.height;
    if (restantes > 0 && resto < layoutMeasurement.height * MARGEN_EN_PANTALLAS) verMas();
  };

  return { visibles, onScroll };
}

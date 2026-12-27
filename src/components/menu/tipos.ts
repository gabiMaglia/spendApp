import type { Ionicons } from '@expo/vector-icons';

export type Rect = { x: number; y: number; width: number; height: number };

export type Posicion = {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  lado: 'abajo' | 'arriba';
};

/** Un cubo del abanico: va como dato; el `t()` lo resuelve quien lo arma. */
export type OpcionCubo<V> = {
  valor: V;
  tinte: string;
  etiqueta: string;
} & (
  | { icono: React.ComponentProps<typeof Ionicons>['name']; categoria?: undefined; texto?: undefined; fecha?: undefined }
  | { categoria: string; icono?: undefined; texto?: undefined; fecha?: undefined }
  | { texto: string; icono?: undefined; categoria?: undefined; fecha?: undefined }
  | { fecha: { dia: string; mes: string }; icono?: undefined; categoria?: undefined; texto?: undefined }
);

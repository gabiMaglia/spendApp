import React from 'react';
import { Text } from 'react-native';
import { useFormatos } from '@/src/hooks/useFormatos';
import { useHoy } from '@/src/hooks/useHoy';
import { useConflictoForzado, useRemitentesConOferta } from '@/src/hooks/useOfertasDeClave';
import { useFechaRelativa } from '@/src/screens/activity/hooks/useFechaRelativa';

/**
 * `web.output: static` renderiza en servidor, y ahí React exige el tercer
 * argumento de `useSyncExternalStore`: sin él, lanza.
 */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const { renderToString } = require('react-dom/server') as { renderToString: (nodo: React.ReactElement) => string };

it.each([
  ['useFormatos', () => useFormatos().locale],
  ['useFechaRelativa', () => useFechaRelativa(0)],
  ['useHoy', () => String(useHoy())],
  ['useRemitentesConOferta', () => String(useRemitentesConOferta('g').length)],
  ['useConflictoForzado', () => String(useConflictoForzado('g'))],
])('%s se renderiza en servidor', (_, useValor) => {
  function Sonda() {
    return <Text>{useValor()}</Text>;
  }
  expect(() => renderToString(<Sonda />)).not.toThrow();
});

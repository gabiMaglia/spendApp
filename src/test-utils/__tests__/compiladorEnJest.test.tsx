import React from 'react';
import { Text } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useTranslation } from 'react-i18next';
import i18next from 'i18next';
import { expo } from '@/app.json';

/**
 * T-373: Jest tiene que correr el mismo código que la app. Sin React Compiler
 * las pruebas pasaban con un bug que sólo existía compilado (T-364).
 */
function Sonda({ texto }: { texto: string }) {
  return <Text>{texto}</Text>;
}

it('Jest compila con React Compiler si la app lo tiene activo', () => {
  // La caché de memoización que el compilador agrega al principio de cada componente.
  const compilado = /compilerRuntime\.c\)?\(\d+\)/.test(String(Sonda));
  expect(compilado).toBe(expo.experiments.reactCompiler === true);
});

it('el `t` de mentira es estable y cambia sólo con el idioma, como el real', () => {
  const { result, rerender } = renderHook(() => useTranslation());
  const primero = result.current;
  rerender(undefined);
  expect(result.current).toBe(primero);

  act(() => { i18next.emit('languageChanged', 'es'); });
  expect(result.current.t).toBe(primero.t);

  const antes = i18next.language;
  act(() => { i18next.language = 'en'; i18next.emit('languageChanged', 'en'); });
  expect(result.current.t).not.toBe(primero.t);
  expect(result.current.i18n).toBe(primero.i18n);
  i18next.language = antes;
});

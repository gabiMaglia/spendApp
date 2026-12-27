import React from 'react';
import { Text } from 'react-native';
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

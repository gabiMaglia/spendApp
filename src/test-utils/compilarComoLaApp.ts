/**
 * Compila una fuente como lo hace Metro en la app (`babel-preset-expo` con
 * React Compiler, `experiments.reactCompiler` de app.json) y la evalúa. Jest no
 * compila, y ahí se escondió que el compilador tiraba una dependencia (T-364).
 */
import * as fs from 'fs';
import * as path from 'path';

const RAIZ = path.resolve(__dirname, '../..');

/* eslint-disable @typescript-eslint/no-require-imports */
export function compilarComoLaApp(archivo: string, fuente?: string): { codigo: string; modulo: any } {
  const babel = require('@babel/core');
  const preset = require.resolve('babel-preset-expo', {
    paths: [path.dirname(require.resolve('expo/package.json'))],
  });
  const filename = path.join(RAIZ, archivo);
  const { code } = babel.transformSync(fuente ?? fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false, presets: [preset],
    caller: { name: 'metro', platform: 'ios', engine: 'hermes', isDev: false, supportsReactCompiler: true },
  });

  const carpeta = `@/${path.dirname(archivo)}`;
  const requerir = (id: string) => require(id.startsWith('./') ? `${carpeta}/${id.slice(2)}` : id);
  const module = { exports: {} as any };
  new Function('require', 'module', 'exports', code)(requerir, module, module.exports);
  return { codigo: code, modulo: module.exports };
}

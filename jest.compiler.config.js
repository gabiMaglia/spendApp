/**
 * T-373: las pruebas con React Compiler, como la app (`experiments.reactCompiler`
 * en app.json). Metro avisa a babel-preset-expo con `supportsReactCompiler`; el
 * preset de jest-expo no, así que sin esto las pruebas corren otro código.
 */
const preset = require('jest-expo/jest-preset');
const base = require('./package.json').jest;

const CLAVE = '\\.[jt]sx?$';
const [transformador, opciones] = preset.transform[CLAVE];

module.exports = {
  ...base,
  transform: {
    [CLAVE]: [transformador, { ...opciones, caller: { ...opciones.caller, supportsReactCompiler: true } }],
  },
  cacheDirectory: require('os').tmpdir() + '/jest-compilador',
};

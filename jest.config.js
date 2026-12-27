// Las pruebas corren el mismo código que la app (T-373): `jest-expo` no le avisa
// a `babel-preset-expo` que puede usar React Compiler, Metro sí. Sin eso, un bug
// que sólo existe compilado pasaba en verde (T-364).
const preset = require('jest-expo/jest-preset');
const { expo } = require('./app.json');

const FUENTES = '\\.[jt]sx?$';
const [transformador, opciones] = preset.transform[FUENTES];
const caller = { ...opciones.caller, supportsReactCompiler: expo.experiments?.reactCompiler === true };

module.exports = {
  preset: 'jest-expo',
  transform: { [FUENTES]: [transformador, { ...opciones, caller }] },
  setupFilesAfterEnv: ['<rootDir>/src/test-utils/setup.ts'],
  testTimeout: 30000,
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/$1' },
  modulePathIgnorePatterns: ['<rootDir>/.claude/'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/.claude/', '\\.int\\.test\\.ts$'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|i18next|react-i18next|react-native-mmkv|zustand|uuid|react-native-get-random-values|@noble|number-flow-react-native)',
  ],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/test-utils/**', '!src/**/*.d.ts', '!src/i18n/locales/**'],
};

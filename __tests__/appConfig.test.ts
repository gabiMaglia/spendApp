import type { ExpoConfig } from 'expo/config';

import { aplicarVariante, conGoogleServices, rutaGoogleServices } from '@/app.config';
import appJson from '@/app.json';
import { CANAL_PUSH_ID } from '@/src/services/push/canalAndroid';

const base: ExpoConfig = {
  name: 'HushSplit',
  slug: 'spendApp',
  scheme: 'hushsplit',
  ios: {
    bundleIdentifier: 'com.splitp2p.app',
    usesAppleSignIn: true,
    associatedDomains: ['applinks:hushsplit.github.io'],
  },
  android: { package: 'com.splitp2p.app', versionCode: 22 },
};

describe('aplicarVariante', () => {
  it('sin variante devuelve la config de producción intacta', () => {
    expect(aplicarVariante(base, undefined)).toEqual(base);
  });

  it('production y preview también quedan intactas', () => {
    expect(aplicarVariante(base, 'production')).toEqual(base);
    expect(aplicarVariante(base, 'preview')).toEqual(base);
  });

  it('development cambia nombre, identificadores y esquema para convivir con la productiva', () => {
    const dev = aplicarVariante(base, 'development');
    expect(dev.name).toBe('HushSplit Dev');
    expect(dev.scheme).toBe('hushsplit-dev');
    expect(dev.ios?.bundleIdentifier).toBe('com.splitp2p.app.dev');
    expect(dev.android?.package).toBe('com.splitp2p.app.dev');
  });

  it('development no reclama los universal links de producción y conserva el resto', () => {
    const dev = aplicarVariante(base, 'development');
    expect(dev.ios?.associatedDomains).toBeUndefined();
    expect(dev.ios?.usesAppleSignIn).toBe(true);
    expect(dev.android?.versionCode).toBe(22);
    expect(dev.slug).toBe('spendApp');
  });

  it('no muta la config que recibe', () => {
    aplicarVariante(base, 'development');
    expect(base.ios?.bundleIdentifier).toBe('com.splitp2p.app');
    expect(base.ios?.associatedDomains).toEqual(['applinks:hushsplit.github.io']);
  });

  it('tolera una config sin ios ni android', () => {
    const dev = aplicarVariante({ name: 'HushSplit', slug: 'spendApp' }, 'development');
    expect(dev.name).toBe('HushSplit Dev');
    expect(dev.ios?.bundleIdentifier).toBeUndefined();
  });
});

describe('rutaGoogleServices', () => {
  it('usa el archivo que EAS monta en la variable GOOGLE_SERVICES_JSON', () => {
    expect(rutaGoogleServices({ GOOGLE_SERVICES_JSON: '/eas/tmp/google-services.json' })).toBe('/eas/tmp/google-services.json');
  });
  it('sin variable cae al archivo local (ignorado por git)', () => {
    expect(rutaGoogleServices({})).toBe('./google-services.json');
  });
});

describe('conGoogleServices', () => {
  it('lo pone en android y deja el resto igual', () => {
    const out = conGoogleServices(base, { GOOGLE_SERVICES_JSON: '/x.json' });
    expect(out.android?.googleServicesFile).toBe('/x.json');
    expect(out.android?.package).toBe('com.splitp2p.app');
  });
  it('sirve igual para la variante dev: un solo archivo con los dos paquetes', () => {
    const dev = conGoogleServices(aplicarVariante(base, 'development'), {});
    expect(dev.android?.package).toBe('com.splitp2p.app.dev');
    expect(dev.android?.googleServicesFile).toBe('./google-services.json');
  });
  it('sin sección android no la inventa', () => {
    expect(conGoogleServices({ name: 'x', slug: 'x' }, {}).android).toBeUndefined();
  });
});

describe('plugin expo-notifications en app.json', () => {
  it('declara el mismo canal por defecto que crea la app', () => {
    const plugins = appJson.expo.plugins as unknown[];
    const entrada = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-notifications') as [string, { defaultChannel: string }] | undefined;
    expect(entrada?.[1].defaultChannel).toBe(CANAL_PUSH_ID);
  });
});

import {
  mergeAccounts, ALIAS_BASE, SALIDA_PENDIENTE_BASE,
} from '../accountLink';
import { createSecureStorage } from '@/src/utils/secureStorage';

/** ARQ-5 (T-325): cuatro reglas de la fusión de cuentas que no tenían test. */

const ORIGEN = 'apple:000123.abc';
const DESTINO = 'google:11887766';

type Bucket = Parameters<typeof createSecureStorage>[0];

const escribir = (bucket: Bucket, base: string, uid: string, valor: unknown) =>
  createSecureStorage(bucket).set(`${base}::u:${uid}`, JSON.stringify(valor));

const leer = <T>(bucket: Bucket, base: string, uid: string): T =>
  JSON.parse(createSecureStorage(bucket).getString(`${base}::u:${uid}`) ?? '[]') as T;

beforeEach(() => {
  (['auth', 'groupkeys', 'notices'] as const).forEach(b => createSecureStorage(b).clearAll());
});

describe('claves de grupo', () => {
  const clave = (key: string, epoch: number) => ({ groupId: 'g1', key, epoch });

  it('a igual época gana la clave de la cuenta destino', () => {
    escribir('groupkeys', 'data_v1', ORIGEN, [clave('de-origen', 2)]);
    escribir('groupkeys', 'data_v1', DESTINO, [clave('de-destino', 2)]);

    mergeAccounts(ORIGEN, DESTINO);

    expect(leer('groupkeys', 'data_v1', DESTINO)).toEqual([clave('de-destino', 2)]);
  });
});

describe('alias', () => {
  it('la cuenta destino nunca queda como alias de sí misma', () => {
    // El origen ya había absorbido al destino en una fusión anterior.
    escribir('auth', ALIAS_BASE, ORIGEN, [DESTINO]);

    mergeAccounts(ORIGEN, DESTINO);

    expect(leer('auth', ALIAS_BASE, DESTINO)).toEqual([ORIGEN]);
  });
});

describe('avisos', () => {
  const aviso = (readAt: number | null) => ({ id: 'n1', createdAt: 1_000, readAt });

  it.each([
    ['el origen', 5_000, null],
    ['el destino', null, 5_000],
  ])('el «leído» sobrevive cuando sólo lo tenía %s', (_lado, enOrigen, enDestino) => {
    escribir('notices', 'inbox_v1', ORIGEN, [aviso(enOrigen)]);
    escribir('notices', 'inbox_v1', DESTINO, [aviso(enDestino)]);

    mergeAccounts(ORIGEN, DESTINO);

    expect(leer('notices', 'inbox_v1', DESTINO)).toEqual([aviso(5_000)]);
  });
});

describe('salida de grupo pendiente (T-252)', () => {
  it('pasa a la cuenta destino sin perder las que ya tenía', () => {
    escribir('groupkeys', SALIDA_PENDIENTE_BASE, ORIGEN, ['g-origen']);
    escribir('groupkeys', SALIDA_PENDIENTE_BASE, DESTINO, ['g-destino']);

    mergeAccounts(ORIGEN, DESTINO);

    expect(leer<string[]>('groupkeys', SALIDA_PENDIENTE_BASE, DESTINO).sort())
      .toEqual(['g-destino', 'g-origen']);
  });
});

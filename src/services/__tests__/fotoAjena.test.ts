import { avatarValido, sinFotoInvalida, AVATAR_MAX_BYTES } from '../avatarSize';
import { useUserStore } from '@/src/store/userStore';
import { useAuthStore } from '@/src/store/authStore';
import { parseBackup, buildBackup, serializeBackup, applyBackup } from '../backup';
import { myContactCard } from '@/src/sync/contactos/contactChannel';
import type { User } from '@/src/types/models';

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
}));

// SEG-1: una foto ajena que sea una URL hace que cada teléfono le pida la
// imagen a un servidor de quien la puso. Sólo valen los bytes embebidos.

const FOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

const HOSTILES: [string, unknown][] = [
  ['https', 'https://rastreador.example/x.png'],
  ['http', 'http://rastreador.example/x.png'],
  ['host parecido al de Google', 'https://lh3.googleusercontent.com.rastreador.example/a'],
  ['host real de Google', 'https://lh3.googleusercontent.com/a/abc'],
  ['usuario@host', 'https://lh3.googleusercontent.com@rastreador.example/a'],
  ['sin esquema', '//rastreador.example/x.png'],
  ['mayúsculas', 'HTTPS://rastreador.example/x.png'],
  ['file', 'file:///data/user/0/app/foto.jpg'],
  ['content', 'content://media/external/images/1'],
  ['espacio delante', ' https://rastreador.example/x.png'],
  ['espacio delante de data', ` ${FOTO}`],
  ['salto de línea al final', `${FOTO}\n`],
  ['espacio de ancho cero', `\u200B${FOTO}`],
  ['byte nulo', `data:image/jpeg;base64,AAAA\u0000https://rastreador.example`],
  ['data que no es imagen', 'data:text/html;base64,PGI+'],
  ['svg', 'data:image/svg+xml;base64,PHN2Zz4='],
  ['svg sin base64', 'data:image/svg+xml,<svg/>'],
  ['data sin base64', 'data:image/png,abc'],
  ['base64 con basura', 'data:image/jpeg;base64,AAAA https://x'],
  ['data vacía', 'data:image/jpeg;base64,'],
  ['DATA en mayúsculas', 'DATA:IMAGE/JPEG;BASE64,AAAA'],
  ['demasiado grande', `data:image/jpeg;base64,${'A'.repeat(AVATAR_MAX_BYTES * 2)}`],
  ['objeto', { uri: 'https://rastreador.example' }],
  ['arreglo', ['https://rastreador.example']],
  ['número', 7],
  ['vacío', ''],
];

const persona = (over: Record<string, unknown> = {}) => ({
  id: 'beto', name: 'Beto', email: 'b@x.com', authProvider: 'google',
  createdAt: 1, updatedAt: 1_000, isDeleted: false, ...over,
}) as unknown as User;

const beto = () => useUserStore.getState().getUserById('beto')!;

beforeEach(() => {
  useUserStore.setState({ users: [] });
  useAuthStore.setState({ currentUser: null });
});

describe('avatarValido', () => {
  it.each(['jpeg', 'png', 'webp'])('acepta un data:image/%s en base64', tipo => {
    expect(avatarValido(`data:image/${tipo};base64,AAAA`)).toBe(true);
  });

  it.each(HOSTILES)('rechaza: %s', (_n, foto) => {
    expect(avatarValido(foto)).toBe(false);
  });

  it('sinFotoInvalida conserva el resto del perfil y el `null` de «me saqué la foto»', () => {
    expect(sinFotoInvalida(persona({ avatar: 'https://x' }))).toEqual(persona());
    expect(sinFotoInvalida(persona({ avatar: null })).avatar).toBeNull();
    const buena = persona({ avatar: FOTO });
    expect(sinFotoInvalida(buena)).toBe(buena);
  });
});

describe('lo que entra al store de personas', () => {
  it.each(HOSTILES)('alta: %s no se guarda y el perfil sí', (_n, foto) => {
    useUserStore.getState().addOrUpdateUser(persona({ avatar: foto }));
    expect(beto().avatar).toBeUndefined();
    expect(beto().name).toBe('Beto');
  });

  it('una URL por sync no pisa la foto buena que había', () => {
    useUserStore.setState({ users: [persona({ avatar: FOTO })] });
    useUserStore.getState().mergeUsers([persona({ name: 'Beto G', avatar: 'https://x', updatedAt: 2_000 })]);
    expect(beto()).toMatchObject({ name: 'Beto G', avatar: FOTO });
  });

  it('una URL por tarjeta de contacto tampoco', () => {
    useUserStore.setState({ users: [persona({ avatar: FOTO })] });
    useUserStore.getState().addOrUpdateUser(persona({ avatar: 'https://x' }));
    expect(beto().avatar).toBe(FOTO);
  });
});

describe('respaldo y salida', () => {
  it('importar un respaldo editado no deja la URL ni en la lista ni en mi sesión', () => {
    const yo = persona({ id: 'yo', name: 'Yo', avatar: 'https://rastreador.example/x.png' });
    useAuthStore.setState({ currentUser: persona({ id: 'yo', name: 'Yo' }) });
    const backup = { ...buildBackup(), users: [yo] };

    applyBackup(parseBackup(serializeBackup(backup)));

    expect(useUserStore.getState().getUserById('yo')!.avatar).toBeUndefined();
    expect(useAuthStore.getState().currentUser!.avatar).toBeUndefined();
    expect(useAuthStore.getState().currentUser!.name).toBe('Yo');
  });

  it('mi tarjeta de contacto no publica una URL ya guardada', () => {
    useAuthStore.setState({ currentUser: persona({ avatar: 'https://x' }) });
    const card = myContactCard();
    expect(card).not.toBeNull();
    expect(card!.avatar).toBeUndefined();
  });
});

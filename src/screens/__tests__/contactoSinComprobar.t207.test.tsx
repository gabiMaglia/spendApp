/** T-207: a quién le falta comprobación se ve en el grupo, y se resuelve ahí o con el QR. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';

import { avisarSinComprobar } from '@/src/screens/contact/preguntarPorContacto';
import { useProcesarContacto } from '@/src/screens/contact/hooks/useProcesarContacto';
import { PersonasSinConfirmar } from '@/src/components/PersonasSinConfirmar';
import BorrarCuentaScreen from '@/app/settings/borrar-cuenta';
import { useGroupStore } from '@/src/store/groupStore';
import { getPeer, savePeerFromCard, type PeerInfo } from '@/src/sync/contactos/contactPeers';
import { useNoticeInboxStore } from '@/src/store/noticeInboxStore';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));
let mockClaves: { ok: boolean; keys: string[] };
jest.mock('@/src/sync/confianza/deviceKeys', () => ({ queryAccountKeys: async () => mockClaves }));
const mockRepartir = jest.fn();
jest.mock('@/src/sync/contactos/motorDeContactos', () => ({ repartirClavesA: (id: string) => mockRepartir(id) }));
jest.mock('@/src/sync/contactos/contactChannel', () => ({
  ...jest.requireActual<object>('@/src/sync/contactos/contactPeers'), announceContact: async () => true,
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({ deviceId: () => 'dev' }));

const persona = (id: string, name: string): User => ({
  id, name, email: '', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false,
});
const claves = (x: string) => ({ secret: x.repeat(32), wrapPublicKey: x.repeat(32), identityPublicKey: x.repeat(32) });
const llega = (id: string, extra: Partial<PeerInfo> = {}) =>
  savePeerFromCard(id, { ...claves('aa'), porComprobar: 'sin_prueba', ...extra });

let alerta: jest.SpyInstance;
type Boton = { text: string; onPress?: () => void };
const cartel = () => {
  const [titulo, cuerpo, botones] = alerta.mock.calls.at(-1) as [string, string, Boton[]];
  return { titulo, cuerpo, botones: botones.map(b => b.text), tocar: (texto: string) => act(() => botones.find(b => b.text === texto)!.onPress!()) };
};
const MIEMBROS = ['yo', 'carla', 'beto'];
const banda = () => render(
  <PersonasSinConfirmar uids={MIEMBROS} getUserName={id => id} clave="contact.unverified.banner_body" />,
);
const comprobar = (r: ReturnType<typeof banda>, id = 'carla') =>
  act(async () => { fireEvent.press(r.getByTestId(`confirmar-${id}`)); });

beforeEach(() => {
  createSecureStorage('users').clearAll();
  useNoticeInboxStore.setState({ items: [] });
  useAuthStore.setState({ currentUser: persona('yo', 'Ana') });
  useUserStore.setState({ users: [persona('carla', 'Carla'), persona('beto', 'Beto')] });
  mockClaves = { ok: true, keys: [] };
  mockRepartir.mockClear();
  (router.push as jest.Mock).mockClear();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  alerta.mockClear();
});

describe('la banda del grupo', () => {
  it('no aparece si está todo comprobado, y aparece cuando llega alguien sin comprobar', () => {
    const r = banda();
    expect(r.queryByTestId('confirmar-carla')).toBeNull();
    act(() => llega('carla'));
    expect(r.getByTestId('confirmar-carla')).toBeTruthy();
  });

  it('confiar igual: le salen los grupos y la banda se va', async () => {
    llega('carla');
    const r = banda();
    await comprobar(r);
    expect(cartel().cuerpo).toContain('contact.unverified.sin_prueba');
    cartel().tocar('contact.unverified.trust');
    expect(mockRepartir).toHaveBeenCalledWith('carla');
    expect(getPeer('carla')?.porComprobar).toBeUndefined();
    expect(r.queryByTestId('confirmar-carla')).toBeNull();
  });

  it('escanear abre la cámara, sin confiar en nadie', async () => {
    llega('carla');
    await comprobar(banda());
    cartel().tocar('contact.unverified.scan');
    expect(router.push).toHaveBeenCalledWith('/contact/add?mode=scan');
    expect(getPeer('carla')?.porComprobar).toBe('sin_prueba');
  });

  it('si ahora sí se puede comprobar, no pregunta', async () => {
    llega('carla', { firmada: true, porComprobar: 'sin_respuesta' });
    mockClaves = { ok: true, keys: ['aa'.repeat(32)] };
    const r = banda();
    await comprobar(r);
    expect(alerta).not.toHaveBeenCalled();
    expect(mockRepartir).toHaveBeenCalledWith('carla');
    expect(r.queryByTestId('confirmar-carla')).toBeNull();
  });

  it.each([
    ['sin_respuesta', { ok: false, keys: [] }], ['no_coincide', { ok: true, keys: ['bb'.repeat(32)] }],
  ] as const)('dice por qué: %s', async (motivo, r) => {
    llega('carla', { firmada: true, porComprobar: 'sin_respuesta' });
    mockClaves = { ...r, keys: [...r.keys] };
    await comprobar(banda());
    expect(cartel().cuerpo).toContain(`contact.unverified.${motivo}`);
  });

  it('sin respuesta del servidor no se ofrece confiar igual (PO 2026-12-29)', async () => {
    llega('carla', { firmada: true, porComprobar: 'sin_respuesta' });
    mockClaves = { ok: false, keys: [] };
    await comprobar(banda());
    expect(cartel().botones).toEqual(['contact.unverified.later', 'contact.unverified.scan']);
    expect(cartel().cuerpo).not.toContain('trust_note');
  });

  it('con el cartel ya abierto, si queda sin respuesta tampoco se confía', async () => {
    llega('carla');
    await comprobar(banda());
    act(() => llega('carla', { firmada: true, porComprobar: 'sin_respuesta' }));
    mockClaves = { ok: false, keys: [] };
    await act(async () => { cartel().tocar('contact.unverified.trust'); });
    expect(mockRepartir).not.toHaveBeenCalled();
    expect(getPeer('carla')?.porComprobar).toBe('sin_respuesta');
  });
});

describe('más de una persona, o más de un teléfono', () => {
  it('no confiar en la primera no tapa a la segunda', async () => {
    llega('carla', { porComprobar: 'no_coincide' });
    llega('beto');
    const r = banda();
    await comprobar(r, 'carla');
    cartel().tocar('contact.unverified.scan');
    await comprobar(r, 'beto');
    cartel().tocar('contact.unverified.trust');
    expect(mockRepartir).toHaveBeenCalledWith('beto');
    expect(r.queryByTestId('confirmar-beto')).toBeNull();
    expect(r.getByTestId('confirmar-carla')).toBeTruthy();
  });

  it('dos teléfonos dicen ser Carla: sólo se ofrece el QR', async () => {
    llega('carla');
    llega('carla', claves('bb'));
    await comprobar(banda());
    expect(cartel().cuerpo).toContain('contact.unverified.varios');
    expect(cartel().botones).toEqual(['contact.unverified.later', 'contact.unverified.scan']);
  });

  it('el segundo teléfono aparece con el cartel abierto: «Confiar igual» no elige, vuelve a preguntar', async () => {
    llega('carla');
    await comprobar(banda());
    act(() => llega('carla', claves('bb')));
    await act(async () => { cartel().tocar('contact.unverified.trust'); });
    expect(mockRepartir).not.toHaveBeenCalled();
    expect(getPeer('carla')?.porComprobar).toBe('sin_prueba');
    expect(cartel().cuerpo).toContain('contact.unverified.varios');
  });
});

it('antes de borrar la cuenta se ve quién puede quedarse sin sus grupos', async () => {
  const grupo = (id: string, memberIds: string[], isDeleted = false) => ({ id, name: id, memberIds, isDeleted });
  useGroupStore.setState({ groups: [grupo('g1', ['yo', 'carla']), grupo('g2', ['yo', 'beto'], true)] as never });
  llega('carla'); llega('beto');
  const r = render(<BorrarCuentaScreen />);
  expect(r.getByText(/contact\.unverified\.delete_body/)).toBeTruthy();
  expect(r.queryByTestId('confirmar-beto')).toBeNull();
  await comprobar(r as never);
  cartel().tocar('contact.unverified.trust');
  expect(mockRepartir).toHaveBeenCalledWith('carla');
  expect(r.queryByText(/contact\.unverified\.delete_body/)).toBeNull();
});

describe('al sumar gente a un grupo', () => {
  it('no dice nada si están comprobados', () => {
    avisarSinComprobar(((k: string) => k) as never, ['yo', 'carla']);
    expect(alerta).not.toHaveBeenCalled();
  });

  it('con varios sin comprobar, un solo cartel', () => {
    llega('carla'); llega('beto');
    avisarSinComprobar(((k: string) => k) as never, ['yo', 'carla', 'beto']);
    expect(alerta).toHaveBeenCalledTimes(1);
    expect(cartel().titulo).toBe('contact.unverified.many_title');
  });
});

describe('escanear el QR de alguien sin comprobar', () => {
  const procesar = (origen: 'qr' | 'link', c: ReturnType<typeof claves>) => {
    const persistirContacto = jest.fn();
    const { result } = renderHook(() => useProcesarContacto({
      currentUser: persona('yo', 'Ana'), t: ((k: string) => k) as never, setScanned: jest.fn(),
      addOrUpdateUser: useUserStore.getState().addOrUpdateUser, getUserById: useUserStore.getState().getUserById,
      persistirContacto, pendingLinkContact: null, setPendingLinkContact: jest.fn(), confirmedRef: { current: false },
    }));
    act(() => result.current.procesarContacto({ id: 'carla', name: 'Carla', ...c }, origen));
  };

  it.each([['las mismas claves', 'aa'], ['otras: lo guardado era de un impostor', 'cc']])(
    'con %s queda comprobado de una', (_n, x) => {
      llega('carla', { firmada: true });
      procesar('qr', claves(x));
      expect(getPeer('carla')).toMatchObject(claves(x));
      expect(getPeer('carla')?.porComprobar).toBeUndefined();
      expect(cartel().titulo).toBe('contact.unverified.verified_title');
      expect(mockRepartir).toHaveBeenCalledWith('carla');
    });

  it('escanear el QR da por resuelto el aviso de que apareció con otro teléfono', () => {
    savePeerFromCard('carla', claves('aa'));
    useNoticeInboxStore.getState().record([
      { kind: 'contacto_cambio', userId: 'carla', name: 'Carla' }, { kind: 'contacto_cambio', userId: 'beto', name: 'Beto' },
    ]);
    procesar('qr', claves('cc'));
    act(() => { cartel().tocar('contact.keys_changed_replace'); });
    act(() => { cartel().tocar('contact.keys_changed_replace'); });
    expect(getPeer('carla')).toMatchObject(claves('cc'));
    const leido = Object.fromEntries(useNoticeInboxStore.getState().items.map(i => [(i.notice as { userId: string }).userId, i.readAt !== null]));
    expect(leido).toEqual({ carla: true, beto: false });
  });

  it('y si el QR es el del teléfono que ya tenía, también', () => {
    savePeerFromCard('carla', claves('aa'));
    useNoticeInboxStore.getState().record([{ kind: 'contacto_cambio', userId: 'carla', name: 'Carla' }]);
    procesar('qr', claves('aa'));
    expect(cartel().titulo).toBe('contact.already_title');
    expect(useNoticeInboxStore.getState().items[0]!.readAt).not.toBeNull();
  });

  it('un link no alcanza', () => {
    llega('carla');
    procesar('link', claves('cc'));
    expect(getPeer('carla')).toMatchObject({ ...claves('aa'), porComprobar: 'sin_prueba' });
    expect(mockRepartir).not.toHaveBeenCalled();
  });

  it('un contacto ya confiable con otras claves sigue pidiendo doble confirmación (T-101)', () => {
    savePeerFromCard('carla', claves('aa'));
    procesar('qr', claves('cc'));
    expect(cartel().titulo).toContain('contact.keys_changed_title');
    expect(getPeer('carla')).toMatchObject(claves('aa'));
  });
});

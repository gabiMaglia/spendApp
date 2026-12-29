import { renderHook, act } from '@testing-library/react-native';
import { Alert } from 'react-native';

import * as DocumentPicker from 'expo-document-picker';
import * as secureStorage from '@/src/utils/secureStorage';
import { useRespaldo } from '../useRespaldo';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import type { BackupFile } from '@/src/services/backup';
import type { User } from '@/src/types/models';

let mockArchivo = '';
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///x.hushsplit' }] })),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation(() => ({ text: async () => mockArchivo })),
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
}));
const mockAdoptar = jest.fn();
jest.mock('@/src/services/adoptarRespaldoDeInvitado', () => ({
  ...jest.requireActual('@/src/services/adoptarRespaldoDeInvitado'),
  adoptarRespaldoDeInvitado: (...a: unknown[]) => mockAdoptar(...a),
}));

const DUENO: User = {
  id: 'invitado-viejo', updatedAt: 1, isDeleted: false, name: 'Gabi', email: '',
  authProvider: 'guest', createdAt: 0,
};
const SESION: User = { ...DUENO, id: 'invitado-nuevo', name: 'Invitado' };

function respaldo(users: User[]): BackupFile {
  return {
    format: 'splitp2p-backup', version: 3, exportedAt: 1, groups: [], expenses: [], payments: [],
    users, personalEntries: [],
    personalBudget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false },
    ownerId: DUENO.id,
  };
}

/** Botones del último Alert.alert. */
function botones() {
  const llamada = (Alert.alert as jest.Mock).mock.calls.at(-1);
  return { titulo: llamada[0] as string, botones: llamada[2] as { text: string; onPress?: () => void }[] };
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockReset().mockImplementation(() => {});
  mockAdoptar.mockReset();
  useGroupStore.setState({ groups: [] });
  useExpenseStore.setState({ expenses: [] });
  usePaymentStore.setState({ payments: [] });
});

describe('useRespaldo.handleImport · invitado (T-249)', () => {
  it('invitado vacío + respaldo de invitado: ofrece «Seguir como…» y al aceptar adopta la identidad', async () => {
    useAuthStore.setState({ currentUser: SESION });
    mockArchivo = JSON.stringify(respaldo([DUENO]));
    const { result } = renderHook(() => useRespaldo());

    await act(async () => { await result.current.handleImport(); });

    const { titulo, botones: b } = botones();
    expect(titulo).toBe('backup.guest_title');
    expect(mockAdoptar).not.toHaveBeenCalled();
    act(() => b[1].onPress!());
    expect(mockAdoptar).toHaveBeenCalledWith(expect.objectContaining({ ownerId: DUENO.id }), DUENO);
  });

  it('si el respaldo dice que también es otra persona, la nombra antes (T-415)', async () => {
    useAuthStore.setState({ currentUser: SESION });
    mockArchivo = JSON.stringify({ ...respaldo([DUENO, { ...DUENO, id: 'ana', name: 'Ana' }]), aliases: ['ana'] });
    const { result } = renderHook(() => useRespaldo());

    await act(async () => { await result.current.handleImport(); });

    const [titulo, cuerpo] = (Alert.alert as jest.Mock).mock.calls.at(-1);
    expect(titulo).toBe('backup.guest_title');
    expect(cuerpo).toContain('backup.import_identities');
    expect(cuerpo).toContain('Ana');
  });

  it('cancelar no adopta ni importa nada', async () => {
    useAuthStore.setState({ currentUser: SESION });
    mockArchivo = JSON.stringify(respaldo([DUENO]));
    const { result } = renderHook(() => useRespaldo());

    await act(async () => { await result.current.handleImport(); });

    // El primer botón es «cancelar» y no tiene acción.
    expect(botones().botones[0].onPress).toBeUndefined();
    expect(mockAdoptar).not.toHaveBeenCalled();
  });

  it('sesión de Google: sigue el camino de siempre (respaldo ajeno)', async () => {
    useAuthStore.setState({ currentUser: { ...SESION, authProvider: 'google' } });
    mockArchivo = JSON.stringify(respaldo([DUENO]));
    const { result } = renderHook(() => useRespaldo());

    await act(async () => { await result.current.handleImport(); });

    expect(botones().titulo).toBe('backup.foreign_title');
  });

  it('invitado que ya tiene grupos: sigue el camino de siempre (respaldo ajeno)', async () => {
    useAuthStore.setState({ currentUser: SESION });
    useGroupStore.setState({ groups: [{
      id: 'g', updatedAt: 1, isDeleted: false, name: 'g', memberIds: [], miembros: {},
      currency: 'ARS', createdAt: 0, createdById: 'x',
    }] });
    mockArchivo = JSON.stringify(respaldo([DUENO]));
    const { result } = renderHook(() => useRespaldo());

    await act(async () => { await result.current.handleImport(); });

    expect(botones().titulo).toBe('backup.foreign_title');
  });
});

describe('useRespaldo.handleImport · almacén caído (T-374)', () => {
  it('no abre el selector ni importa nada: avisa', async () => {
    const degradado = jest.spyOn(secureStorage, 'almacenDegradado').mockReturnValue(true);
    (DocumentPicker.getDocumentAsync as jest.Mock).mockClear();
    useAuthStore.setState({ currentUser: SESION });
    mockArchivo = JSON.stringify(respaldo([DUENO]));
    const { result } = renderHook(() => useRespaldo());

    await act(async () => { await result.current.handleImport(); });

    expect(Alert.alert).toHaveBeenLastCalledWith('backup.import_error_title', 'backup.sin_almacen');
    expect(DocumentPicker.getDocumentAsync).not.toHaveBeenCalled();
    expect(mockAdoptar).not.toHaveBeenCalled();
    degradado.mockRestore();
  });
});

describe('useRespaldo.handleImport · texto de la confirmación (T-346)', () => {
  const cuerpo = () => (Alert.alert as jest.Mock).mock.calls.at(-1)[1] as string;

  async function hastaConfirmar(sesion: User, over: Partial<BackupFile> = {}) {
    useAuthStore.setState({ currentUser: sesion });
    mockArchivo = JSON.stringify({ ...respaldo([DUENO]), ...over });
    const { result } = renderHook(() => useRespaldo());
    await act(async () => { await result.current.handleImport(); });
    if (botones().titulo === 'backup.foreign_title') act(() => botones().botones[1].onPress!());
  }

  it('con un respaldo ajeno no promete lo mismo que con el propio', async () => {
    await hastaConfirmar({ ...SESION, authProvider: 'google' });
    expect(cuerpo()).toBe('backup.import_confirm_foreign_body');
  });

  it('con el propio', async () => {
    await hastaConfirmar(DUENO);
    expect(cuerpo()).toBe('backup.import_confirm_body');
  });

  it('si el propio dice que también soy otra persona, la nombra antes (T-415)', async () => {
    await hastaConfirmar(DUENO, { aliases: ['ana'], users: [DUENO, { ...DUENO, id: 'ana', name: 'Ana' }] });
    expect(cuerpo()).toContain('backup.import_identities');
    expect(cuerpo()).toContain('Ana');
    expect(cuerpo()).toContain('backup.import_confirm_body');
  });

  it('uno que no dice de quién es pasa por el aviso de ajeno (T-415)', async () => {
    await hastaConfirmar(DUENO, { ownerId: undefined });
    expect((Alert.alert as jest.Mock).mock.calls.map(c => c[0])).toContain('backup.foreign_title');
    expect(cuerpo()).toBe('backup.import_confirm_foreign_body');
  });
});

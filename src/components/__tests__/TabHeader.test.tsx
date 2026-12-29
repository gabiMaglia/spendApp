import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { TabHeader } from '../TabHeader';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useNoticeInboxStore } from '@/src/store/noticeInboxStore';
import { registrarOferta } from '@/src/sync/invitaciones/groupKeyOffers';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { KeyConflictNotice } from '@/src/services/syncNotices';
import type { User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

/** Un data URI mínimo: alcanza para que `Avatar` dibuje una `<Image>`. */
const FOTO = 'data:image/png;base64,iVBORw0KGgo=';

const ANA = { id: 'ana', name: 'Ana' } as User;

function crearProgress(valor = 0) {
  return renderHook(() => useSharedValue(valor)).result.current;
}

function montar() {
  return render(<TabHeader title="Test" progress={crearProgress()} />);
}

beforeEach(() => {
  useAuthStore.setState({ currentUser: ANA });
  useUserStore.setState({ users: [ANA] });
  useGroupStore.setState({ groups: [] });
  useNoticeInboxStore.setState({ items: [] });
});

/**
 * **Un solo header para las seis tabs** (PO 2026-09-02).
 *
 * Antes cada tab lo armaba a mano y ninguna coincidía: el dashboard tenía
 * campana y moneda, Actividad ninguna de las dos, Perfil ni siquiera avatar.
 * La bandeja de avisos existía en UNA pantalla — enterarse de algo dependía de
 * en qué tab estabas parado.
 */
describe('el header trae siempre lo mismo', () => {
  it('el avatar muestra la FOTO de perfil cuando hay', () => {
    useAuthStore.setState({ currentUser: { ...ANA, avatar: FOTO } as User });

    const r = montar();
    expect(r.UNSAFE_getAllByType(require('react-native').Image).length).toBeGreaterThan(0);
  });

  // Sin foto no se rompe: cae a las iniciales, que es lo que había antes.
  it('sin foto cae a las iniciales', () => {
    const r = montar();
    expect(r.UNSAFE_queryAllByType(require('react-native').Image)).toHaveLength(0);
    expect(r.getByTestId('header-profile')).toBeTruthy();
  });

  it('el engranaje lleva al perfil (PO 2026-09-22: la foto ya no navega)', () => {
    const { router } = require('expo-router');
    fireEvent.press(montar().getByTestId('header-settings-btn'));
    expect(router.push).toHaveBeenCalledWith(expect.stringContaining('user'));
  });

  it('la campana abre la bandeja', () => {
    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    expect(r.getByText('notifications.inbox_title')).toBeTruthy();
  });

  it('el selector de moneda abre la hoja de monedas', () => {
    const r = montar();
    // El chip del header dice sólo el código; la hoja lista símbolo + código.
    fireEvent.press(r.getByText('ARS'));
    expect(r.getAllByText(/USD/).length).toBeGreaterThan(0);
  });
});

/**
 * **T-119 (PO 2026-09-13): abrir la campana marca leídas las que NO piden
 * acción.** Las accionables (T-186: `sync_down`, `group_key_conflict`, etc. —
 * `deletion` y `settlement_pending` se sacaron con el modo «con acuerdo» y el
 * acuse) siguen pendientes hasta resolverse — sólo mirarlas no alcanza.
 */
describe('abrir la campana marca leídas las que no piden acción (T-119)', () => {
  const SIN_ACCION = {
    id: 'n1', createdAt: 1, readAt: null,
    notice: { kind: 'expenses' as const, groupId: 'g1', groupName: 'Asado', count: 1 },
  };
  const CON_ACCION = {
    id: 'n2', createdAt: 2, readAt: null,
    notice: { kind: 'sync_down' as const, groupId: 'g1', groupName: 'Asado', reason: 'too_large' as const },
  };

  beforeEach(() => {
    useNoticeInboxStore.setState({ items: [SIN_ACCION, CON_ACCION] });
  });

  it('el badge baja de 2 a 1 al abrir: sólo se marcó la que no pide acción', () => {
    const r = montar();
    expect(r.getAllByText('2').length).toBeGreaterThan(0);

    fireEvent.press(r.getByTestId('notice-bell'));

    expect(useNoticeInboxStore.getState().items.find(i => i.id === 'n1')!.readAt).not.toBeNull();
    expect(useNoticeInboxStore.getState().items.find(i => i.id === 'n2')!.readAt).toBeNull();
    expect(r.queryAllByText('2')).toHaveLength(0);
    expect(r.getAllByText('1').length).toBeGreaterThan(0);
  });
});

/**
 * **T-114/T-115/PO 2026-09-22: la foto conserva el anillo de marca, pero deja
 * de ser un botón** — el engranaje pasa a ser el ÚNICO camino a "Yo", en las
 * cuatro tabs.
 */
describe('el avatar del header conserva el anillo de marca (T-115)', () => {
  it('el avatar lleva un borde (anillo) de color de marca', () => {
    const r = montar();
    const boton = r.getByTestId('header-profile');
    const conAnillo = boton.findAllByType(View).filter((v: ReturnType<typeof boton.findAllByType>[number]) => {
      const flat = StyleSheet.flatten(v.props.style);
      return flat?.borderWidth > 0 && !!flat?.borderColor;
    });
    expect(conAnillo.length).toBeGreaterThan(0);
  });

  it('el engranaje mantiene el accessibilityLabel "Tu perfil" (i18n, clave sin cambios)', () => {
    const r = montar();
    // El mock de i18n en este proyecto devuelve la CLAVE, nunca el string
    // traducido — así que lo que se prueba es que sigue siendo esta clave.
    expect(r.getByTestId('header-settings-btn').props.accessibilityLabel).toBe('dashboard.go_to_profile');
  });
});

/**
 * **T-114: el saludo de Inicio vive en el header, no en el contenido.**
 */
describe('subtítulo (saludo) — sólo cuando la pantalla lo pasa', () => {
  it('sin subtitle, no aparece ningún saludo', () => {
    const r = montar();
    expect(r.queryByTestId('header-subtitle')).toBeNull();
  });

  it('con subtitle, aparece arriba del título', () => {
    const r = render(<TabHeader title="Tus cuentas" subtitle="Hola, Ana" progress={crearProgress()} />);
    expect(r.getByTestId('header-subtitle')).toBeTruthy();
    expect(r.getByText('Hola, Ana')).toBeTruthy();
    // T-128: "Tus cuentas" vive en dos lugares — el título grande (siempre en
    // el DOM, recortado por el header al colapsar) y el título chico junto a
    // la foto de perfil (oculto por opacidad hasta que se colapsa).
    expect(r.getAllByText('Tus cuentas', { includeHiddenElements: true }).length).toBe(2);
    // El chico está oculto al lector de pantalla (T-128): se anuncia UNA sola vez.
    expect(r.getAllByText('Tus cuentas').length).toBe(1);
  });
});

/**
 * **Guard de clase.** El valor de unificar el header es que la próxima tab lo
 * herede sin acordarse. Una tab que monte `CollapsibleHeader` a mano se queda
 * sin campana —o sea, sin forma de enterarse de nada— y nadie lo nota hasta que
 * a alguien no le llegue un aviso. Falla por diferencia, como el inventario de
 * la bandeja.
 */
describe('ninguna tab arma su propio header', () => {
  it('las cinco usan TabHeader', () => {
    const dir = join(__dirname, '..', '..', '..', 'app', '(tabs)');
    const tabs = readdirSync(dir).filter(f => f.endsWith('.tsx') && f !== '_layout.tsx');

    expect(tabs.length).toBe(5);
    for (const tab of tabs) {
      const src = readFileSync(join(dir, tab), 'utf8');
      expect(`${tab}: ${src.includes('<TabHeader')}`).toBe(`${tab}: true`);
      expect(`${tab}: ${src.includes('<CollapsibleHeader')}`).toBe(`${tab}: false`);
    }
  });
});

/**
 * T-136: el aviso de claves en disputa se resuelve eligiendo, no leyéndolo.
 * Tocarlo abre la tarjeta; «Decidir después» la cierra y el aviso sigue
 * pendiente.
 */
describe('T-136 · el aviso de claves en disputa abre la elección', () => {
  const conflicto: KeyConflictNotice = {
    kind: 'group_key_conflict', groupId: 'g1', groupName: 'Viaje',
    senderIds: ['u-beto', 'u-mallory'],
  };

  function dosOfertas(): void {
    registrarOferta({ groupId: 'g1', fromUserId: 'u-beto', key: 'cd'.repeat(32), epoch: 1, origen: 'contact', receivedAt: 0, adoptada: false });
    registrarOferta({ groupId: 'g1', fromUserId: 'u-mallory', key: 'ab'.repeat(32), epoch: 1, origen: 'contact', receivedAt: 0, adoptada: false });
  }

  beforeEach(() => {
    createSecureStorage('groupkeys').clearAll();
    useNoticeInboxStore.setState({ items: [{ id: 'n1', readAt: null, createdAt: 0, notice: conflicto }] });
  });

  const leido = () => useNoticeInboxStore.getState().items[0]!.readAt;

  it('tocar el aviso abre la tarjeta con los remitentes y NO lo marca leído', () => {
    dosOfertas();
    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));

    expect(r.getByTestId('key-conflict-card')).toBeTruthy();
    expect(r.getByTestId('key-conflict-sender-u-beto')).toBeTruthy();
    expect(r.getByTestId('key-conflict-sender-u-mallory')).toBeTruthy();
    expect(leido()).toBeNull();
  });

  it('con la tarjeta abierta, una oferta que llega se suma (T-375)', () => {
    dosOfertas();
    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));

    act(() => {
      registrarOferta({ groupId: 'g1', fromUserId: 'u-caro', key: 'ef'.repeat(32), epoch: 1, origen: 'contact', receivedAt: 0, adoptada: false });
    });
    expect(r.queryByTestId('key-conflict-sender-u-caro') !== null).toBe(true);
  });

  it('«Decidir después» cierra la tarjeta y el aviso sigue pendiente', () => {
    dosOfertas();
    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));
    fireEvent.press(r.getByTestId('key-conflict-later'));

    expect(r.queryByTestId('key-conflict-card')).toBeNull();
    expect(leido()).toBeNull();
  });

  it('si ya no hay conflicto (menos de dos ofertas), tocarlo lo marca leído sin abrir nada', () => {
    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));

    expect(r.queryByTestId('key-conflict-card')).toBeNull();
    expect(leido()).not.toBeNull();
  });
});

it('T-207: el aviso de un contacto con otro teléfono sigue pendiente hasta tocarlo, y abre la cámara', () => {
  useNoticeInboxStore.getState().record([{ kind: 'contacto_cambio', userId: 'carla', name: 'Carla' }]);
  const leido = () => useNoticeInboxStore.getState().items[0]!.readAt;
  const r = montar();
  fireEvent.press(r.getByTestId('notice-bell'));
  expect(leido()).toBeNull();
  fireEvent.press(r.getByTestId(`notice-${useNoticeInboxStore.getState().items[0]!.id}`));
  expect(router.push).toHaveBeenCalledWith('/contact/add?mode=scan');
  expect(leido()).not.toBeNull();
});

/**
 * Important #2 de la revisión final del traspaso (T-058): un aviso
 * `group_replaced` tiene que llevar al grupo NUEVO, no al viejo. `abrirAviso`
 * era genérico y navegaba siempre por `aviso.groupId`, que en este `kind`
 * apunta justo al grupo archivado que ya no sirve.
 */
describe('group_replaced navega al grupo NUEVO, no al archivado (revisión final)', () => {
  const traspaso = {
    kind: 'group_replaced' as const, groupId: 'g-viejo', groupName: 'Viaje',
    newGroupId: 'g-nuevo', newGroupName: 'Viaje (2)',
  };

  beforeEach(() => {
    useNoticeInboxStore.setState({ items: [{ id: 'n1', readAt: null, createdAt: 0, notice: traspaso }] });
  });

  it('con el grupo nuevo vivo, navega a /groups/<newGroupId>', () => {
    useGroupStore.setState({ groups: [
      { id: 'g-viejo', name: 'Viaje', memberIds: ['ana'], miembros: {}, currency: 'ARS', createdAt: 0, updatedAt: 0, isDeleted: false, createdById: 'ana' },
      { id: 'g-nuevo', name: 'Viaje (2)', memberIds: ['ana'], miembros: {}, currency: 'ARS', createdAt: 0, updatedAt: 0, isDeleted: false, createdById: 'ana' },
    ] });

    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));

    expect(router.push).toHaveBeenCalledWith(expect.stringContaining('g-nuevo'));
    expect(router.push).not.toHaveBeenCalledWith(expect.stringContaining('g-viejo'));
  });

  it('marca el aviso leído al tocarlo', () => {
    useGroupStore.setState({ groups: [
      { id: 'g-nuevo', name: 'Viaje (2)', memberIds: ['ana'], miembros: {}, currency: 'ARS', createdAt: 0, updatedAt: 0, isDeleted: false, createdById: 'ana' },
    ] });

    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));

    expect(useNoticeInboxStore.getState().items[0]!.readAt).not.toBeNull();
  });

  it('si el grupo nuevo todavía no llegó por sync, avisa y no navega', () => {
    useGroupStore.setState({ groups: [] });
    // `alert` no existe en el entorno de test (no es un browser ni RN real) —
    // igual que el `alert` gemelo de la rama genérica un poco más abajo en
    // `abrirAviso`, que tampoco tiene test propio hoy.
    (global as any).alert = jest.fn();

    const r = montar();
    (router.push as jest.Mock).mockClear();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));

    expect((global as any).alert).toHaveBeenCalledWith('notifications.inbox_gone');
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('pedido que venció sin salir (T-316)', () => {
  it('tocarlo lo marca leído y no busca un grupo que nunca llegó', () => {
    (global as any).alert = jest.fn();
    useNoticeInboxStore.setState({ items: [{
      id: 'n1', createdAt: 1, readAt: null,
      notice: { kind: 'join_claim_stalled' as const, groupId: 'g1', groupName: 'Viaje', inviteToken: 't', sinEnviar: 'grupo' as const },
    }] });
    const r = montar();
    fireEvent.press(r.getByTestId('notice-bell'));
    fireEvent.press(r.getByTestId('notice-n1'));
    expect(useNoticeInboxStore.getState().items[0]!.readAt).not.toBeNull();
    expect((global as any).alert).not.toHaveBeenCalled();
  });
});

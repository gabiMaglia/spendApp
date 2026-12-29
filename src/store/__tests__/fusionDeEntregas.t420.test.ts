import { mergeAccounts } from '@/src/store/accountLink';
import { useAuthStore } from '@/src/store/authStore';
import {
  guardarEntrega, K_ENTREGAS, listarEntregas, marcarEntregada, yaLeEntregueA, yaSalio, type Entrega,
} from '@/src/store/entregasStore';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { User } from '@/src/types/models';

/**
 * T-420: las entregas son una por link Y teléfono (T-416). Al enlazar la cuenta
 * se unían sólo por link, y de dos teléfonos sobrevivía uno: se perdía la clave
 * pendiente del otro, o la prueba de que ya se la habíamos dado.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const CLAVE = 'ab'.repeat(32);
const TEL_1 = '11'.repeat(32);
const TEL_2 = '2c'.repeat(32);

const como = (id: string) => useAuthStore.setState({
  currentUser: { id, name: id, email: '', authProvider: 'google', createdAt: 0, updatedAt: 0, isDeleted: false } as User,
});

const entrega = (wrapPublicKey: string, token = 'link-1'): Entrega => ({
  groupId: 'g1', groupName: 'Viaje', token, inviterFingerprint: 'huella', expiresAt: 1,
  userId: 'beto', wrapPublicKey, identityPublicKey: `id-${wrapPublicKey}`, enviada: false,
}) as Entrega;

const telefonos = () => listarEntregas().map(e => e.wrapPublicKey).sort();

beforeEach(() => {
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
});

describe('T-420 · enlazar la cuenta conserva las entregas de cada teléfono', () => {
  it('dos teléfonos con el mismo link: pasan las dos, cada una con su estado', () => {
    como('invitado');
    guardarEntrega(entrega(TEL_1));
    marcarEntregada(entrega(TEL_1), CLAVE);
    guardarEntrega(entrega(TEL_2));

    mergeAccounts('invitado', 'cuenta');
    como('cuenta');

    expect(telefonos()).toEqual([TEL_1, TEL_2]);
    expect(yaSalio(entrega(TEL_1), CLAVE)).toBe(true);
    expect(yaSalio(entrega(TEL_2), CLAVE)).toBe(false);
    expect(yaLeEntregueA('g1', 'beto', TEL_1, `id-${TEL_1}`)).toBe(true);
    expect(yaLeEntregueA('g1', 'beto', TEL_2, `id-${TEL_2}`)).toBe(true);
  });

  it('las dos que ya estaban en la cuenta no se pierden al sumar otra', () => {
    como('cuenta');
    guardarEntrega(entrega(TEL_1));
    guardarEntrega(entrega(TEL_2));
    como('invitado');
    guardarEntrega(entrega(TEL_1, 'link-2'));

    mergeAccounts('invitado', 'cuenta');
    como('cuenta');

    expect(listarEntregas().map(e => [e.token, e.wrapPublicKey])).toEqual([
      ['link-1', TEL_1], ['link-1', TEL_2], ['link-2', TEL_1],
    ]);
  });

  it('un teléfono en cada cuenta con el mismo link: quedan los dos', () => {
    como('cuenta');
    guardarEntrega(entrega(TEL_1));
    como('invitado');
    guardarEntrega(entrega(TEL_2));

    mergeAccounts('invitado', 'cuenta');
    como('cuenta');

    expect(telefonos()).toEqual([TEL_1, TEL_2]);
  });

  it('repetir la fusión no duplica ni deshace lo que ya salió', () => {
    como('invitado');
    guardarEntrega(entrega(TEL_2));
    mergeAccounts('invitado', 'cuenta');
    como('cuenta');
    marcarEntregada(entrega(TEL_2), CLAVE);

    // El mismo teléfono, con la clave escrita en mayúsculas.
    como('invitado');
    guardarEntrega(entrega(TEL_2.toUpperCase()));
    mergeAccounts('invitado', 'cuenta');
    como('cuenta');

    expect(listarEntregas()).toHaveLength(1);
    expect(yaSalio(entrega(TEL_2), CLAVE)).toBe(true);
  });
});

/** Lo que quedó escrito en el teléfono, sin pasar por el store. */
function enDisco(cuenta: string, lista: unknown[]): void {
  createSecureStorage('groupkeys').set(`${K_ENTREGAS}::u:${cuenta}`, JSON.stringify(lista));
}

describe.each([
  ['sin la clave del teléfono', undefined],
  ['con la clave en null', null],
  ['con un número en la clave', 5],
])('T-420 · una entrega dañada (%s)', (_caso, wrapPublicKey) => {
  const rota = { ...entrega(TEL_1), wrapPublicKey };

  it.each([['invitado', 'cuenta'], ['cuenta', 'invitado']])(
    'en «%s» no corta la fusión ni tapa a la sana del mismo link', (conRota, conSana) => {
      enDisco(conRota, [rota]);
      enDisco(conSana, [entrega(TEL_2)]);

      mergeAccounts('invitado', 'cuenta');
      como('cuenta');

      expect(listarEntregas().map(e => e.wrapPublicKey)).toContain(TEL_2);
    });

  it('no impide guardar ni marcar otra', () => {
    enDisco('cuenta', [rota]);
    como('cuenta');

    guardarEntrega(entrega(TEL_2));
    marcarEntregada(entrega(TEL_2), CLAVE);

    expect(yaSalio(entrega(TEL_2), CLAVE)).toBe(true);
  });
});

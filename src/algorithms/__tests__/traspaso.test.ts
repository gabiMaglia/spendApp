import { esGastoDeTraspaso, sucesorPresente } from '../traspaso';
import type { Expense, Group } from '@/src/types/models';

const CREADO = 1_000_000;
const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g1', name: 'Viaje', memberIds: ['a', 'b'], miembros: {}, currency: 'ARS',
  createdAt: 1, createdById: 'a', updatedAt: 1, isDeleted: false, ...over,
});
const groups = [grupo({ supersededByGroupId: 'g2' }), grupo({ id: 'g2', createdAt: CREADO })];
const gasto = (over: Partial<Expense> = {}): Expense => ({
  id: 'uuid-1', groupId: 'g2', description: 'x', amount: 10, currency: 'ARS', paidById: 'a', splits: [],
  splitMode: 'custom', category: 'other', date: CREADO, createdAt: CREADO, createdById: 'a',
  updatedAt: CREADO, isDeleted: false, ...over,
});

describe('esGastoDeTraspaso', () => {
  it('el id nuevo alcanza solo, aunque no estén los grupos', () => {
    expect(esGastoDeTraspaso(gasto({ id: 'tra_g2_ARS' }), [])).toBe(true);
  });

  it('reconoce el viejo: a medida, en un sucesor y nacido junto con él', () => {
    expect(esGastoDeTraspaso(gasto(), groups)).toBe(true);
    expect(esGastoDeTraspaso(gasto({ createdAt: CREADO + 5 }), groups)).toBe(true);
  });

  it('editarle el reparto no lo convierte en un gasto común', () => {
    expect(esGastoDeTraspaso(gasto({ splitMode: 'equal', updatedAt: CREADO + 60_000 }), groups)).toBe(true);
  });

  it.each([
    ['cargado después, también a medida', { createdAt: CREADO + 60_000 }],
    ['una cuota recurrente', { id: `rec_p_${CREADO}` }],
    ['en un grupo que no es sucesor', { groupId: 'g1' }],
  ])('no confunde un gasto común: %s', (_n, over) => {
    expect(esGastoDeTraspaso(gasto(over), groups)).toBe(false);
  });
});

describe('sucesorPresente', () => {
  it('sólo si está en el teléfono, vivo y soy miembro', () => {
    const [viejo, nuevo] = groups;
    expect(sucesorPresente(viejo, groups, 'b')).toBe(nuevo);
    expect(sucesorPresente(viejo, [viejo], 'b')).toBeUndefined();
    expect(sucesorPresente(viejo, [viejo, { ...nuevo, isDeleted: true }], 'b')).toBeUndefined();
    expect(sucesorPresente(viejo, groups, 'z')).toBeUndefined();
    expect(sucesorPresente(nuevo, groups, 'b')).toBeUndefined();
  });
});

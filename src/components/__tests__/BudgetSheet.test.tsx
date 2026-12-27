import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { BudgetSheet } from '@/src/components/BudgetSheet';
import { usePersonalStore } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import type { FxCache } from '@/src/services/fx';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
let mockCache: FxCache | null = null;
let mockPedido: Promise<FxCache | null> | null = null;
jest.mock('@/src/services/fx', () => ({
  ...jest.requireActual('@/src/services/fx'),
  readCache: () => mockCache,
  ensureRates: () => mockPedido ?? Promise.resolve(mockCache),
}));

const budget = () => usePersonalStore.getState().budget;
const abrir = () => render(<BudgetSheet visible onClose={jest.fn()} />);

beforeEach(() => {
  mockPedido = null;
  mockCache = { base: 'USD', rates: { USD: 1, ARS: 1000, CLP: 900 }, fetchedAt: 1, nextUpdateAt: 0 };
  useSettingsStore.setState({ displayCurrency: 'CLP' });
  usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
});

describe('BudgetSheet (T-313)', () => {
  it('«incluir lo que me deben» se anuncia como interruptor, con su estado (T-381)', () => {
    const r = abrir();
    const interruptor = () => r.getByRole('switch', { name: /personal.include_owed/ });
    expect(interruptor().props.accessibilityState).toEqual({ checked: false });
    fireEvent.press(interruptor());
    expect(interruptor().props.accessibilityState).toEqual({ checked: true });
  });

  it('crea el presupuesto en la moneda de pantalla, sin decimales en CLP', () => {
    const r = abrir();
    expect(r.getByTestId('budget-symbol').props.children).toBe('$');
    fireEvent.changeText(r.getByTestId('budget-input'), '100000');
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'CLP', monthlyAmount: 100_000, currencyChosen: true });
  });

  it('usa el símbolo de la moneda de pantalla', () => {
    useSettingsStore.setState({ displayCurrency: 'BRL' });
    expect(abrir().getByTestId('budget-symbol').props.children).toBe('R$');
  });

  it('guardar sin tocar el monto no lo convierte', () => {
    usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false } });
    const r = abrir();
    // 1.000 ARS = 1 USD = 900 CLP
    expect(r.getByTestId('budget-input').props.value).toBe('900');
    fireEvent.press(r.getByText('personal.include_owed'));
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: true });
  });

  it('sin cotización no propone un número y guardar no borra el presupuesto', () => {
    mockCache = null;
    usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false } });
    const r = abrir();
    expect(r.getByTestId('budget-input').props.value).toBe('');
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'ARS', monthlyAmount: 100_000 });
  });

  it('T-342: cambiar el monto y volver al propuesto conserva lo guardado', () => {
    usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false } });
    const r = abrir();
    fireEvent.changeText(r.getByTestId('budget-input'), '9000');
    fireEvent.changeText(r.getByTestId('budget-input'), '900');
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'ARS', monthlyAmount: 100_000 });
  });

  it('T-342: escribir otro monto lo guarda en la moneda de pantalla', () => {
    usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false } });
    const r = abrir();
    fireEvent.changeText(r.getByTestId('budget-input'), '901');
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'CLP', monthlyAmount: 901 });
  });

  it('T-351: sin cotización, escribir y borrar el monto sí cambia lo guardado', () => {
    mockCache = null;
    usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false } });
    const r = abrir();
    fireEvent.changeText(r.getByTestId('budget-input'), '5');
    fireEvent.changeText(r.getByTestId('budget-input'), '');
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'CLP', monthlyAmount: 0 });
  });

  it('T-351: con la cotización llegada tarde, volver al propuesto conserva lo guardado', async () => {
    const cache = mockCache;
    mockCache = null;
    let llega!: () => void;
    mockPedido = new Promise(res => { llega = () => res(cache); });
    usePersonalStore.setState({ budget: { currency: 'ARS', monthlyAmount: 100_000, includeOwedToMe: false } });
    const r = abrir();
    await act(async () => { llega(); });
    expect(r.getByTestId('budget-input').props.value).toBe('900');
    fireEvent.changeText(r.getByTestId('budget-input'), '9000');
    fireEvent.changeText(r.getByTestId('budget-input'), '900');
    fireEvent.press(r.getByTestId('budget-save'));
    expect(budget()).toMatchObject({ currency: 'ARS', monthlyAmount: 100_000 });
  });

  it('al reabrir muestra lo guardado, no el borrador anterior', () => {
    const r = abrir();
    fireEvent.changeText(r.getByTestId('budget-input'), '5');
    r.rerender(<BudgetSheet visible={false} onClose={jest.fn()} />);
    r.rerender(<BudgetSheet visible onClose={jest.fn()} />);
    expect(r.getByTestId('budget-input').props.value).toBe('');
  });
});

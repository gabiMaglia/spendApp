import React from 'react';
import { act, render } from '@testing-library/react-native';
import i18n from '@/src/i18n';
import { MoneyText } from '@/src/components/MoneyText';
import { NavegadorDeMes } from '@/src/components/NavegadorDeMes';
import { BloqueQuienPone } from '@/src/screens/activity/metricas/BloqueQuienPone';
import { EntryRow } from '@/src/screens/personal/components/EntryRow';
import { EventRow } from '@/src/screens/activity/components/EventRow';
import { monthLabel } from '@/src/utils/monthLabel';
import type { ActivityKind } from '@/src/store/selectors';
import type { PersonalEntry } from '@/src/types/models';

/**
 * T-375: la plata y los meses memorizados no se enteraban del cambio de idioma
 * en las pantallas que siguen montadas. Nada acá vuelve a renderizar desde
 * afuera: el componente se tiene que enterar solo.
 */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const cambiarA = (idioma: string) => act(async () => { await i18n.changeLanguage(idioma); });

beforeEach(() => cambiarA('es'));
afterAll(() => cambiarA('es'));

it('MoneyText cambia los separadores', async () => {
  const r = render(<MoneyText minor={123456} code="USD" />);
  expect(r.getByText('US$1.234,56')).toBeTruthy();
  await cambiarA('en');
  expect(r.queryByText('US$1,234.56') !== null).toBe(true);
});

it('el navegador de mes cambia el nombre del mes', async () => {
  const r = render(<NavegadorDeMes activeMonth="2026-03" atCurrentMonth onChangeMonth={() => {}} />);
  const antes = monthLabel('2026-03', 'es');
  expect(r.getByText(antes)).toBeTruthy();
  await cambiarA('en');
  expect(r.queryByText(monthLabel('2026-03', 'en')) !== null).toBe(true);
});

it('«Quién pone más» reformatea los montos', async () => {
  const filas = [{ userId: 'beto', pago: 123456, leToca: 100 }];
  const r = render(
    <BloqueQuienPone filas={filas} grupos={[{ id: 'g', name: 'Viaje' }]} grupoId="g"
      onElegirGrupo={() => {}} nombreDe={() => 'Beto'} moneda="USD" />,
  );
  expect(r.getByText('US$1.234,56')).toBeTruthy();
  await cambiarA('en');
  expect(r.queryByText('US$1,234.56') !== null).toBe(true);
});

it('la fila de Actividad reformatea el monto', async () => {
  const event = {
    kind: 'expense_added', groupName: 'Viaje',
    expense: { id: 'e', description: 'Asado', amount: 123456, currency: 'USD', paidById: 'beto', splits: [], date: Date.now() },
  } as unknown as ActivityKind;
  const r = render(
    <EventRow event={event} trust={'verificado' as never} currentUserId="ana"
      getUserName={() => 'Beto'} onRestore={() => {}} />,
  );
  expect(r.getByText('US$1.234,56')).toBeTruthy();
  await cambiarA('en');
  expect(r.queryByText('US$1,234.56') !== null).toBe(true);
});

it('la fila de Personal reescribe la fecha', async () => {
  const fecha = new Date(2026, 2, 15, 12).getTime();
  const entry = { id: 'p', kind: 'expense', description: 'Café', amount: 100, currency: 'ARS', date: fecha, category: 'food' } as unknown as PersonalEntry;
  const escrita = (idioma: string) => new Date(fecha).toLocaleDateString(idioma, { day: 'numeric', month: 'short' });
  const r = render(<EntryRow entry={entry} onRemove={() => {}} />);
  expect(r.getByText(escrita('es'), { exact: false })).toBeTruthy();
  await cambiarA('en');
  expect(r.queryByText(escrita('en'), { exact: false }) !== null).toBe(true);
});

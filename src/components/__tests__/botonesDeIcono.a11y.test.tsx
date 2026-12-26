import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { DetailHeader } from '@/src/components/CollapsibleHeader';
import { BottomSheet } from '@/src/components/sheet/BottomSheet';
import { ActivitySearchBar } from '@/src/screens/activity/components/ActivitySearchBar';
import { TarjetaMiCuenta } from '@/src/screens/cuenta/components/TarjetaMiCuenta';
import { BarraUtilidades } from '@/src/screens/expense/components/BarraUtilidades';
import { AccionesDelHeader } from '@/src/screens/expenseDetail/components/AccionesDelHeader';
import { ContactRow } from '@/src/screens/friends/components/ContactRow';
import { EntryRow } from '@/src/screens/personal/components/EntryRow';
import type { PersonalEntry } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));

/** T-317: un botón de sólo ícono se encuentra por rol y nombre. */
const boton = (name: string) => screen.getByRole('button', { name });

describe('botones de sólo ícono', () => {
  it.each([
    [undefined, 'common.go_back'],
    ['close' as const, 'common.close'],
  ])('header de detalle (icon=%s) se llama %s', (icon, nombre) => {
    const onBack = jest.fn();
    render(<DetailHeader title="X" icon={icon} onBack={onBack} />);
    fireEvent.press(boton(nombre));
    expect(onBack).toHaveBeenCalled();
  });

  it('cerrar de la hoja', () => {
    const onClose = jest.fn();
    render(<BottomSheet visible title="T" onClose={onClose}><Text>x</Text></BottomSheet>);
    fireEvent.press(boton('common.close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('editar y borrar gasto', () => {
    const onBorrar = jest.fn();
    render(<AccionesDelHeader expenseId="e" puedeEditar puedeBorrar onBorrar={onBorrar} />);
    expect(boton('expense.edit_title')).toBeTruthy();
    fireEvent.press(boton('expense.delete_title'));
    expect(onBorrar).toHaveBeenCalled();
  });

  it('cámara y adjunto en Clásico, con estado cuando hay comprobante', () => {
    render(
      <BarraUtilidades
        receiptUri="file://r.jpg" onReceiptChange={() => {}} note="" onOpenNote={() => {}}
        isIncome={false} isEditMode={false} groupName="G" onOpenGroup={() => {}}
        date={new Date()} onOpenDate={() => {}}
      />,
    );
    expect(boton('expense.receipt_camera').props.accessibilityState).toEqual({ selected: true });
    expect(boton('expense.receipt_file')).toBeTruthy();
  });

  it('borrar contacto dice a quién', () => {
    const onRemove = jest.fn();
    render(
      <ContactRow userId="u" name="Ana" currency="ARS" conHistorial={false} puedeSaldar={false}
        onRemove={onRemove} onSettle={() => {}} />,
    );
    fireEvent.press(boton('friends.remove_a11y({"name":"Ana"})'));
    expect(onRemove).toHaveBeenCalledWith('u', 'Ana');
  });

  it('borrar movimiento dice cuál', () => {
    const entry = {
      id: '1', kind: 'expense', description: 'Pan', amount: 100, currency: 'ARS',
      date: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
    } as unknown as PersonalEntry;
    const onRemove = jest.fn();
    render(<EntryRow entry={entry} onRemove={onRemove} />);
    fireEvent.press(boton('personal.remove_a11y({"name":"Pan"})'));
    expect(onRemove).toHaveBeenCalledWith(entry);
  });

  it('limpiar la búsqueda', () => {
    const onChange = jest.fn();
    render(<ActivitySearchBar value="pan" onChangeText={onChange} />);
    fireEvent.press(boton('activity.clear_search'));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('editar el perfil', () => {
    const onEditar = jest.fn();
    render(<TarjetaMiCuenta currentUser={null} onCambiarFoto={() => {}} onEditar={onEditar} />);
    fireEvent.press(boton('profile.edit_profile_title'));
    expect(onEditar).toHaveBeenCalled();
  });
});

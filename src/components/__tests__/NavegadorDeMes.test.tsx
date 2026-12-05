import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { NavegadorDeMes } from '@/src/components/NavegadorDeMes';

describe('NavegadorDeMes', () => {
  it('las dos flechas tienen nombre accesible traducido', () => {
    const { getByTestId } = render(<NavegadorDeMes activeMonth="2026-09" atCurrentMonth={false} onChangeMonth={() => {}} />);
    expect(getByTestId('month-nav-anterior').props.accessibilityLabel).toBe('common.prev_month');
    expect(getByTestId('month-nav-siguiente').props.accessibilityLabel).toBe('common.next_month');
  });

  it('cambia de mes con las flechas y › no responde en el mes actual', () => {
    const onChange = jest.fn();
    const { getByTestId, rerender } = render(<NavegadorDeMes activeMonth="2026-09" atCurrentMonth onChangeMonth={onChange} />);
    fireEvent.press(getByTestId('month-nav-anterior'));
    expect(onChange).toHaveBeenCalledWith('2026-08');
    onChange.mockClear();
    fireEvent.press(getByTestId('month-nav-siguiente'));
    expect(onChange).not.toHaveBeenCalled();
    rerender(<NavegadorDeMes activeMonth="2026-09" atCurrentMonth={false} onChangeMonth={onChange} />);
    fireEvent.press(getByTestId('month-nav-siguiente'));
    expect(onChange).toHaveBeenCalledWith('2026-10');
  });
});

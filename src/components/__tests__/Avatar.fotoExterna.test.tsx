import React from 'react';
import { Image } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { Avatar } from '../Avatar';

// SEG-1: lo que ya quedó guardado antes del filtro tampoco puede salir a la red.
describe('Avatar con una foto que no son bytes propios', () => {
  it.each([
    'https://rastreador.example/x.png',
    'file:///tmp/x.jpg',
    'data:image/svg+xml;base64,PHN2Zz4=',
  ])('%s: no dibuja la imagen, muestra las iniciales', foto => {
    render(<Avatar name="Ana Gómez" photo={foto} />);
    expect(screen.UNSAFE_queryByType(Image)).toBeNull();
    expect(screen.getByText('AG')).toBeTruthy();
  });

  it('con un data URI de imagen la dibuja', () => {
    render(<Avatar name="Ana Gómez" photo="data:image/jpeg;base64,AAAA" />);
    expect(screen.UNSAFE_getByType(Image).props.source).toEqual({ uri: 'data:image/jpeg;base64,AAAA' });
  });
});

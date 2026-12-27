import { conAlfa, contraste, tintaSobre } from '@/src/skins/color';

describe('conAlfa', () => {
  it('convierte #RRGGBB a rgba con la opacidad pedida', () => {
    expect(conAlfa('#3A4A5E', 0.35)).toBe('rgba(58,74,94,0.35)');
  });
  it('acepta #RGB', () => {
    expect(conAlfa('#fff', 0.5)).toBe('rgba(255,255,255,0.5)');
  });
  it('un color que no es hex vuelve tal cual', () => {
    expect(conAlfa('rgba(1,2,3,0.4)', 0.9)).toBe('rgba(1,2,3,0.4)');
    expect(conAlfa('transparent', 0.9)).toBe('transparent');
  });
});

describe('contraste', () => {
  it('da los ratios WCAG conocidos, en cualquier orden', () => {
    expect(contraste('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contraste('#fff', '#000')).toBeCloseTo(21, 5);
    expect(contraste('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
  });
});

describe('tintaSobre', () => {
  it('sobre un fondo oscuro elige el blanco', () => {
    expect(tintaSobre('#2F4763', 4.5)).toBe('#FFFFFF');
  });
  it('sobre un fondo claro elige el texto oscuro', () => {
    expect(tintaSobre('#D4A848', 4.5)).toBe('#14171A');
  });
  it('el mínimo decide: el blanco que alcanza para un ícono puede no alcanzar para texto', () => {
    expect(tintaSobre('#8B7CC4', 3)).toBe('#FFFFFF');
    expect(tintaSobre('#8B7CC4', 4.5)).toBe('#14171A');
  });
  it('si ni el blanco ni el texto oscuro llegan, usa negro', () => {
    expect(tintaSobre('#C45447', 4.5)).toBe('#000000');
  });
});

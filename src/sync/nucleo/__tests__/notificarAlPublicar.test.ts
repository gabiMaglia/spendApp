/**
 * T-299 (ADR-018, H-6) · `p_notify`: sólo el MANIFIESTO de una publicación con
 * cambio real timbra. Los cubos van siempre con `false`; la renovación contra
 * el TTL y las republicaciones silenciosas (backup, borrar cuenta) no avisan.
 */
import { publicarPorCubos, type CampoDoc, type EnviarPieza } from '../publicarCubos';
import { type AlmacenPort } from '../sliceLedger';
import { generateGroupKey } from '../envelopeCrypto';
import { RENEWAL_WINDOW_MS } from '../limites';

function memoria(): AlmacenPort {
  const m = new Map<string, string>();
  return { get: k => m.get(k), set: (k, v) => { m.set(k, v); }, delete: k => { m.delete(k); } };
}
const envolver = (campo: string, registros: { id: string }[]): unknown => ({ campo, registros });
const NO_CEDER = async () => {};

function espia() {
  const llamadas: { ckey: string; notificar: boolean }[] = [];
  const enviar: EnviarPieza = async (ckey, _json, notificar) => {
    llamadas.push({ ckey, notificar });
    return { ok: true, seq: llamadas.length };
  };
  return { enviar, llamadas };
}

const v1: CampoDoc[] = [{ campo: 'expenses', registros: [{ id: 'e1' }] }];
const v2: CampoDoc[] = [{ campo: 'expenses', registros: [{ id: 'e1' }, { id: 'e2' }] }];

async function publicar(
  campos: CampoDoc[], almacen: AlmacenPort, key: Uint8Array, ahora: number,
  enviar: EnviarPieza, silenciosa = false,
) {
  return publicarPorCubos(
    campos, envolver, key, almacen, 'topic', 'dev', ahora, enviar, NO_CEDER,
    undefined, undefined, !silenciosa,
  );
}

describe('p_notify al publicar por cubos', () => {
  it('cambio real: cubos con false, manifiesto (el último) con true', async () => {
    const e = espia();
    await publicar(v1, memoria(), generateGroupKey(), 1_000, e.enviar);
    expect(e.llamadas.slice(0, -1).every(l => l.notificar === false)).toBe(true);
    expect(e.llamadas.at(-1)!.notificar).toBe(true);
  });

  it('sin cambios (sólo el manifiesto) no avisa', async () => {
    const almacen = memoria(); const key = generateGroupKey();
    await publicar(v1, almacen, key, 1_000, espia().enviar);
    const e = espia();
    await publicar(v1, almacen, key, 2_000, e.enviar);
    expect(e.llamadas).toHaveLength(1);
    expect(e.llamadas[0]!.notificar).toBe(false);
  });

  it('renovación por vencimiento del TTL (mismo contenido) no avisa', async () => {
    const almacen = memoria(); const key = generateGroupKey();
    await publicar(v1, almacen, key, 1_000, espia().enviar);
    const e = espia();
    await publicar(v1, almacen, key, 1_000 + RENEWAL_WINDOW_MS + 1, e.enviar);
    expect(e.llamadas.length).toBeGreaterThan(1); // reenvió el cubo vencido
    expect(e.llamadas.every(l => l.notificar === false)).toBe(true);
  });

  it('edición posterior vuelve a avisar', async () => {
    const almacen = memoria(); const key = generateGroupKey();
    await publicar(v1, almacen, key, 1_000, espia().enviar);
    const e = espia();
    await publicar(v2, almacen, key, 2_000, e.enviar);
    expect(e.llamadas.at(-1)!.notificar).toBe(true);
  });

  it('publicación silenciosa (backup, borrar cuenta): nada avisa aunque haya cambio', async () => {
    const e = espia();
    await publicar(v1, memoria(), generateGroupKey(), 1_000, e.enviar, true);
    expect(e.llamadas.every(l => l.notificar === false)).toBe(true);
  });

  it('un cubo que deja de existir (salir del grupo, traspaso) cuenta como cambio', async () => {
    const almacen = memoria(); const key = generateGroupKey();
    await publicar(v1, almacen, key, 1_000, espia().enviar);
    const e = espia();
    await publicar([{ campo: 'expenses', registros: [] }], almacen, key, 2_000, e.enviar);
    expect(e.llamadas.at(-1)!.notificar).toBe(true);
  });
});

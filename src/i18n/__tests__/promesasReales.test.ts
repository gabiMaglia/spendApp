import { readFileSync } from 'fs';
import { join } from 'path';
import es from '../locales/es.json';
import en from '../locales/en.json';
import pt from '../locales/pt.json';
import { needsRates } from '@/src/services/fx';
import { DIAS_CON_FALLA } from '@/src/services/deleteAccountRed';

/**
 * **Lo que la app le promete al usuario tiene que ser cierto.**
 *
 * La pantalla de privacidad afirmaba dos cosas falsas: que los gastos «no pasan
 * por la nube» —pasan, cifrados, con cada cambio— y que hay Bluetooth cuando
 * estás cerca, cuando no existe una sola línea de BLE en el proyecto. Las dos
 * venían del plan original y sobrevivieron a la implementación porque nada las
 * ataba al código.
 *
 * Esto NO revisa que el copy sea lindo. Revisa que dos afirmaciones concretas
 * no se puedan escribir mientras el código diga lo contrario. Es el lugar donde
 * el usuario decide si confiar, y una promesa de privacidad de más pesa más que
 * una de menos.
 */

const RAIZ = join(__dirname, '..', '..', '..');
const POLITICA = join(RAIZ, 'docs', 'PRIVACIDAD.md');
const TERMINOS = join(RAIZ, 'docs', 'TERMINOS.md');
const DICTS: Record<string, unknown> = { es, en, pt };

function textos(d: unknown, out: string[] = []): string[] {
  if (typeof d === 'string') out.push(d);
  else if (d && typeof d === 'object') Object.values(d).forEach(v => textos(v, out));
  return out;
}

describe('la app no promete lo que no hace', () => {
  it('no se nombra Bluetooth mientras no haya una dependencia de Bluetooth', () => {
    const pkg = readFileSync(join(RAIZ, 'package.json'), 'utf8');
    const hayBluetooth = /ble-plx|bluetooth|react-native-bluetooth/i.test(pkg);
    if (hayBluetooth) return; // el día que exista, esta promesa pasa a ser verdad

    for (const [lang, dict] of Object.entries(DICTS)) {
      const culpables = textos(dict).filter(t => /bluetooth|\bBLE\b/i.test(t));
      expect(`${lang}: ${JSON.stringify(culpables)}`).toBe(`${lang}: []`);
    }
  });

  /**
   * `publishToGroup` sella el sobre y lo manda al buzón de Supabase con cada
   * cambio. Los datos SÍ pasan por un servidor —cifrados, que es la promesa
   * honesta y además más fuerte—. Decir que no pasan es falso.
   */
  it('no se dice que los datos no pasan por la nube mientras exista el relay', () => {
    const relay = readFileSync(join(RAIZ, 'src', 'sync', 'motor', 'relaySync.ts'), 'utf8');
    if (!/publishToGroup/.test(relay)) return; // sin relay, la promesa sería cierta

    /**
     * Apunta a los DATOS, no a la clave. «La clave nunca sale de tus
     * dispositivos» es CIERTO y es la mitad buena de la promesa; el guard tiene
     * que dejarla pasar. Lo falso es decir que los gastos no viajan.
     *
     * Esta distinción no es teórica: la primera versión de este test marcó como
     * mentira el texto honesto que yo acababa de escribir.
     */
    const SUJETO = '(datos|gastos|expenses|data|dados|despesas)';
    const NIEGA_LA_NUBE = [
      new RegExp(`${SUJETO}[^.]*no pasan por la nube`, 'i'),
      new RegExp(`${SUJETO}[^.]*(viven|vive) s[oó]lo en tu`, 'i'),
      new RegExp(`${SUJETO}[^.]*nunca (salen|sale) de tu dispositivo`, 'i'),
      new RegExp(`${SUJETO}[^.]*don'?t go through the cloud`, 'i'),
      new RegExp(`${SUJETO}[^.]*lives? only on your`, 'i'),
      new RegExp(`${SUJETO}[^.]*never leaves? your device`, 'i'),
      new RegExp(`${SUJETO}[^.]*n[aã]o pass(am|a) pela nuvem`, 'i'),
      new RegExp(`${SUJETO}[^.]*(vivem|vive) s[oó] no seu`, 'i'),
    ];

    for (const [lang, dict] of Object.entries(DICTS)) {
      const culpables = textos(dict).filter(t => NIEGA_LA_NUBE.some(r => r.test(t)));
      expect(`${lang}: ${JSON.stringify(culpables)}`).toBe(`${lang}: []`);
    }
  });

});

/**
 * La política de privacidad hace afirmaciones VERIFICABLES, y es el documento
 * que las tiendas leen y que el usuario puede citar. Vale la misma regla que el
 * copy de la app: si el código deja de cumplirlas, esto se cae.
 *
 * No se revisa la redacción — sólo que cuatro hechos concretos sigan siendo
 * hechos. Cada uno mira el CÓDIGO, no otro texto.
 */
describe('la política de privacidad sigue siendo cierta', () => {
  const politica = () => readFileSync(POLITICA, 'utf8');
  const pkg = () => JSON.parse(readFileSync(join(RAIZ, 'package.json'), 'utf8')) as
    { dependencies: Record<string, string> };

  it('dice que no hay publicidad, y no hay librería de publicidad', () => {
    if (!/No hay publicidad/i.test(politica())) return; // si se saca la promesa, no hay qué guardar
    const deps = Object.keys(pkg().dependencies).join(' ');
    expect(deps).not.toMatch(/mobile-ads|admob|facebook-ads|applovin/i);
  });

  /**
   * **Aviso para el que implemente el reporte de errores (T-078 del plan de
   * lanzamiento): este test te va a frenar, y está bien.** Instalar Sentry o
   * equivalente manda datos de la app a un tercero, y la política dice hoy que
   * no hay nada de eso. El orden correcto es actualizar la política y el
   * formulario de datos de las tiendas, y recién entonces la dependencia — no
   * al revés, y menos borrando esta línea.
   */
  it('dice que no hay analítica, y no hay librería de analítica', () => {
    if (!/No hay anal[íi]tica/i.test(politica())) return;
    const deps = Object.keys(pkg().dependencies).join(' ');
    expect(deps).not.toMatch(/amplitude|mixpanel|segment|firebase\/analytics|posthog|@sentry/i);
  });

  it('dice que no pide micrófono ni Bluetooth, y el app.json los bloquea', () => {
    if (!/NO pide micr[óo]fono/i.test(politica())) return;
    const app = JSON.parse(readFileSync(join(RAIZ, 'app.json'), 'utf8')) as
      { expo: { android: { permissions: string[]; blockedPermissions?: string[] } } };
    const bloqueados = app.expo.android.blockedPermissions ?? [];
    expect(bloqueados).toContain('android.permission.RECORD_AUDIO');
    expect(bloqueados).toContain('android.permission.BLUETOOTH');
    expect(app.expo.android.permissions.join(' ')).not.toMatch(/LOCATION/);
  });

  /**
   * **La misma promesa, del lado de iOS — que hasta T-083 no se verificaba.**
   *
   * `blockedPermissions` es de Android y no tiene equivalente en iOS: allá lo
   * que declara el uso del micrófono es `NSMicrophoneUsageDescription` en el
   * `Info.plist`. El config plugin de `react-native-webrtc` **la inyectaba solo**
   * (`build/withPermissions.js:14-16`), así que la política decía «no pide
   * micrófono» y **el build de iOS lo declaraba igual**, sin que nada fallara.
   *
   * El plugin se fue con T-083. Este test es para que la promesa no se pueda
   * reabrir por el lado que nadie mira: cualquier plugin o cadena que vuelva a
   * declarar micrófono tiene que pasar por acá.
   *
   * ⚠️ **Y el que la inyectaba no era sólo WebRTC.** Al sacarlo, el
   * `Info.plist` GENERADO seguía teniendo la cadena: la pone también
   * `expo-camera` (`plugin/build/withCamera.js:6,10`), con el texto por default
   * en inglés *«Allow $(PRODUCT_NAME) to access your microphone»*. O sea que la
   * promesa estaba rota en iOS **por dos caminos** y ninguno se veía.
   *
   * **Por eso este test NO mira `ios.infoPlist` de `app.json`.** Ahí nunca
   * estuvo la cadena, así que un test que mirara eso pasaría en verde con el
   * micrófono declarado en el binario — un guard que da falso consuelo, que es
   * peor que no tenerlo. Lo que se verifica es **el control real**:
   * `microphonePermission: false` apaga la inyección en iOS y
   * `recordAudioAndroid: false` evita que se agregue en Android
   * (`@expo/config-plugins/build/ios/Permissions.js:28-30`: con `false` la clave
   * se BORRA del plist). Verificado sobre el plist generado el 2026-09-08:
   * con estas dos banderas, cero ocurrencias.
   */
  it('y en iOS no declara micrófono, que es donde la promesa no se veía', () => {
    if (!/NO pide micr[óo]fono/i.test(politica())) return;
    const app = JSON.parse(readFileSync(join(RAIZ, 'app.json'), 'utf8')) as
      { expo: { plugins: (string | [string, Record<string, unknown>])[]; ios?: { infoPlist?: Record<string, unknown> } } };

    const camera = app.expo.plugins.find(
      (p): p is [string, Record<string, unknown>] => Array.isArray(p) && p[0] === 'expo-camera',
    );

    expect(camera?.[1].microphonePermission).toBe(false);
    expect(camera?.[1].recordAudioAndroid).toBe(false);
    // Y que nadie la reintroduzca a mano por el otro lado.
    expect(Object.keys(app.expo.ios?.infoPlist ?? {})).not.toContain('NSMicrophoneUsageDescription');
  });

  /**
   * El plazo no es decorativo: es lo que la política le promete al usuario sobre
   * cuándo desaparece lo que ya no puede borrar a mano. Sale del esquema del
   * buzón, así que si alguien cambia el intervalo, el documento miente.
   */
  /**
   * La política describe «Ajustes → Borrar cuenta». **Ese botón todavía no
   * existe** (T-074), así que la sección lleva una marca de PENDIENTE. Este
   * test ata las dos cosas: la marca se puede sacar el día que el código tenga
   * el borrado, y no antes.
   *
   * Es el mismo error que esta app ya cometió —una pantalla que afirmaba tres
   * cosas que el código no hacía— pero en un documento que además leen las
   * tiendas.
   */
  it('la marca de PENDIENTE del borrado de cuenta se va cuando exista el borrado', () => {
    const { execSync } = require('child_process') as typeof import('child_process');
    const hayBorrado = execSync(
      `grep -rl "deleteAccount\\|borrarCuenta" app src --include='*.ts' --include='*.tsx' ` +
      `--exclude-dir=__tests__ || true`,
      { cwd: RAIZ, encoding: 'utf8' },
    ).trim() !== '';
    const dicePendiente = /PENDIENTE — T-074/.test(politica());
    // Mientras no haya borrado, la marca tiene que estar. Cuando lo haya, sobra.
    expect(`borrado:${hayBorrado} pendiente:${dicePendiente}`)
      .toBe(`borrado:${hayBorrado} pendiente:${!hayBorrado}`);
  });

  it('el plazo de 30 días del buzón es el que dice el SQL, en TODOS los documentos', () => {
    const sql = readFileSync(join(RAIZ, 'supabase', '001_mailbox.sql'), 'utf8');
    const enElSql = /interval\s+'30 days'/.test(sql);
    // Los textos repiten el plazo. Si el SQL cambia, mienten todos a la vez, así
    // que se revisan todos a la vez. Las páginas web entran acá (T-090) y no en
    // un test aparte: el plazo es UNO y el lugar donde se verifica también.
    const web = (n: string) => join(RAIZ, 'docs', 'web', n);
    for (const [nombre, ruta] of [
      ['privacidad', POLITICA],
      ['términos', TERMINOS],
      ['web · borrado', web('borrar-cuenta.es.html')],
      ['web · privacidad', web('privacidad.es.html')],
      ['web · términos', web('terminos.es.html')],
    ] as const) {
      const dice30 = /30 d[íi]as/.test(readFileSync(ruta, 'utf8'));
      expect(`${nombre}: ${dice30}`).toBe(`${nombre}: ${enElSql}`);
    }
  });
});
/**
 * Auditoría pre-tiendas 2026-09-29 (B-2). Cuatro afirmaciones que la app y la
 * política hacían y el código desmentía. Se miran en los tres idiomas de la
 * app, en `docs/PRIVACIDAD.md` y en las tres páginas web de privacidad, que
 * son las que leen las tiendas.
 */
describe('auditoría pre-tiendas: lo que ya no se puede prometer', () => {
  const WEB = ['es', 'en', 'pt'].map(l => join(RAIZ, 'docs', 'web', `privacidad.${l}.html`));
  const documentos = () => [
    readFileSync(POLITICA, 'utf8'),
    ...WEB.map(p => readFileSync(p, 'utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')),
  ];
  const todo = () => [...Object.values(DICTS).flatMap(d => textos(d)), ...documentos()];
  const culpables = (patrones: RegExp[]) => todo().filter(t => patrones.some(r => r.test(t)));

  it('no se dice que no tenemos tu mail ni tu cuenta, mientras la sesión del buzón sea con Google/Apple', () => {
    const auth = readFileSync(join(RAIZ, 'src', 'sync', 'sesion', 'directoryAuth.ts'), 'utf8');
    if (!/signInWithIdToken/.test(auth)) return;
    expect(culpables([
      /no tenemos (una base de datos con[^.]*)?tu mail/i, /no se guarda tu mail/i,
      /no existe en ning[uú]n servidor/i, /no (lo )?mandamos a ning[uú]n servidor/i,
      /don'?t have your e-?mail/i, /(isn'?t|is not) stored/i, /doesn'?t exist on any server/i,
      /n[aã]o temos o seu e-?mail/i, /n[aã]o existe em nenhum servidor/i,
    ])).toEqual([]);
  });

  it('no se promete sincronizar por QR sin servidor: se sacó en T-193', () => {
    expect(culpables([
      /QR[^.]*ning[uú]n servidor/i, /QR[^.]*any server/i, /QR[^.]*nenhum servidor/i,
    ])).toEqual([]);
  });

  it('las notificaciones no avisan pedidos de borrado: el modo con acuerdo se sacó en T-186', () => {
    expect(culpables([/pidi[oó] borrar/i, /asked to delete/i, /pediu para (apagar|excluir)/i])).toEqual([]);
  });

  it('si hay captcha de Cloudflare, la política lo dice', () => {
    const hayTurnstile = /challenges\.cloudflare\.com/.test(
      readFileSync(join(RAIZ, 'src', 'sync', 'sesion', 'turnstileHtml.ts'), 'utf8'));
    if (!hayTurnstile) return;
    for (const d of documentos()) expect(d).toMatch(/Cloudflare/);
  });
});

/**
 * La pantalla de entrada decía «Sin servidor. Sin nube. Sincronización P2P».
 * Las tres cosas son falsas desde que el sync va sólo por el buzón de Supabase
 * (T-083 sacó WebRTC, T-193 el QR). La promesa honesta es otra: nadie más
 * puede leer los gastos (PO 2026-09-29: «Cuentas claras…»).
 */
describe('la app no dice que no hay servidor', () => {
  it('ningún texto promete «sin servidor», «sin nube» ni sync P2P', () => {
    const patrones = [
      /sin servidor/i, /sin nube/i, /\bP2P\b/, /no server/i, /no cloud/i, /sem servidor/i, /sem nuvem/i,
    ];
    for (const [lang, dict] of Object.entries(DICTS)) {
      const culpables = textos(dict).filter(t => patrones.some(r => r.test(t)));
      expect(`${lang}: ${JSON.stringify(culpables)}`).toBe(`${lang}: []`);
    }
  });
});

/**
 * T-379 · Lo que las páginas públicas cuentan de cotizaciones y del borrado de
 * cuenta, atado al código que lo hace.
 */
describe('privacidad y borrado: los textos públicos dicen lo que hace el código', () => {
  const plano = (ruta: string) => readFileSync(join(RAIZ, ...ruta.split('/')), 'utf8')
    .replace(/<[^>]+>/g, ' ').replace(/\*\*/g, '').replace(/\s+/g, ' ');
  const POR_IDIOMA = {
    es: {
      otraMoneda: /la de tu presupuesto es otra/, huella: /huella de la cuenta borrada/,
      invitado: /los datos del invitado que sumaste a la cuenta/, dias: (n: number) => new RegExp(`${n} días distintos`),
      sinApp: 'Si ya no tenés la app o no podés usarla', fecha: /actualizad[ao]s? el (\d+) de diciembre de 2026/,
      correlacion: [/el mismo en todos tus grupos y contactos/, /qué teléfonos comparten un grupo/, /a qué cuenta del buzón corresponde esa actividad/],
      contadores: /se borran solos en menos de dos días/, purga: /como mucho un día después/,
      deMas: /no está atado a tu cuenta|no están en ninguna base de datos|se borran? solos? a los 30 días/i, avisos: /se lo puede relacionar con tu cuenta/,
      falso: /una sola moneda, (esa llamada )?no se hace|[úu]ltimo aviso (cifrado|a tus grupos)|Es el único (dato|período)/i,
    },
    en: {
      otraMoneda: /your budget's currency is a different one/, huella: /fingerprint of the deleted account/,
      invitado: /the data of the guest you added to the account/, dias: (n: number) => new RegExp(`${n} different days`),
      sinApp: 'If you no longer have the app or can\'t use it', fecha: /updated December (\d+), 2026/,
      correlacion: [/the same across all your groups and contacts/, /which phones share a group/, /which mailbox account that activity belongs to/],
      contadores: /delete themselves in less than two days/, purga: /a day later at most/,
      deMas: /isn't tied to your account|not in any database|(delete themselves|deleted on (its|their) own) after 30 days/i, avisos: /it can be linked to your account/,
      falso: /single currency, it never|last (encrypted )?notice|only (retention period|data)/i,
    },
    pt: {
      otraMoneda: /a do seu orçamento é outra/, huella: /impressão da conta excluída/,
      invitado: /os dados do convidado que você somou à conta/, dias: (n: number) => new RegExp(`${n} dias diferentes`),
      sinApp: 'Se você não tem mais o app ou não consegue usá-lo', fecha: /atualizad[ao]s? em (\d+) de dezembro de 2026/,
      correlacion: [/o mesmo em todos os seus grupos e contatos/, /quais telefones compartilham um grupo/, /a qual conta da caixa essa atividade pertence/],
      contadores: /se apagam sozinhos em menos de dois dias/, purga: /no máximo um dia depois/,
      deMas: /não está ligado à sua conta|em nenhum banco de dados|(apagam sozinhos|apagados? sozinhos?) em 30 dias/i, avisos: /dá para relacioná-lo com sua conta/,
      falso: /uma moeda só, isso nunca|último aviso (criptografado|aos seus grupos)|É o único (dado|período)/i,
    },
  } as const;
  const paginas = (l: string) => [`docs/web/privacidad.${l}.html`, `docs/web/borrar-cuenta.${l}.html`];

  it('con una sola moneda SÍ se consulta si la de pantalla es otra, y ningún texto dice lo contrario', () => {
    expect(needsRates(['ARS'], 'USD')).toBe(true);
    expect(plano('docs/PRIVACIDAD.md')).toMatch(POR_IDIOMA.es.otraMoneda);
    for (const [l, p] of Object.entries(POR_IDIOMA)) {
      expect(plano(`docs/web/privacidad.${l}.html`)).toMatch(p.otraMoneda);
    }
  });

  it.each(Object.entries(POR_IDIOMA))('%s: huella, invitado, plazo de días y título', (l, p) => {
    const documentos = [...paginas(l), ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : [])].map(plano);
    for (const d of documentos) {
      expect(d).toMatch(p.huella);
      expect(d).toMatch(p.invitado);
      expect(d).toMatch(p.dias(DIAS_CON_FALLA));
      expect(d).not.toMatch(p.falso);
    }
    expect(plano(`docs/web/borrar-cuenta.${l}.html`)).toContain(p.sinApp);
    for (const d of paginas(l)) expect(plano(d)).toMatch(p.fecha);
  });

  // T-425: `deviceId()` es uno solo para todos los buzones. Si algún día es uno por
  // buzón, este texto pasa a decir de más y hay que revisarlo.
  it.each(Object.entries(POR_IDIOMA))('%s: dice qué puede deducir el servidor sin abrir los paquetes', (l, p) => {
    const cursor = readFileSync(join(RAIZ, 'src', 'sync', 'motor', 'cursor.ts'), 'utf8');
    expect(cursor).toMatch(/export function deviceId\(\): string/);
    for (const d of [`docs/web/privacidad.${l}.html`, ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : [])]) {
      for (const frase of p.correlacion) expect(plano(d)).toMatch(frase);
    }
  });

  it('las tres versiones de cada página llevan la misma fecha', () => {
    const dias = (pagina: string) => Object.entries(POR_IDIOMA)
      .map(([l, p]) => p.fecha.exec(plano(`docs/web/${pagina}.${l}.html`))?.[1]);
    for (const pagina of ['privacidad', 'borrar-cuenta', 'terminos']) {
      const [es, en, pt] = dias(pagina);
      expect(es).toBeDefined();
      expect([en, pt]).toEqual([es, es]);
    }
    for (const [md, pagina] of [['PRIVACIDAD', 'privacidad'], ['TERMINOS', 'terminos']] as const) {
      expect(plano(`docs/${md}.md`)).toContain(`Última actualización: ${dias(pagina)[0]} de diciembre de 2026`);
    }
  });

  // La purga de paquetes corre una vez por día y `fetch_since` no mira el vencimiento.
  it.each(Object.entries(POR_IDIOMA))('%s: no promete de más sobre los paquetes ni los avisos', (l, p) => {
    expect(readFileSync(join(RAIZ, 'supabase', '007_ttl_cron.sql'), 'utf8')).toContain("'15 3 * * *'");
    const documentos = [...paginas(l), ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : [])].map(plano);
    for (const d of documentos) {
      expect(d).toMatch(p.purga);
      expect(d).not.toMatch(p.deMas);
    }
    expect(plano(`docs/web/privacidad.${l}.html`)).toMatch(p.avisos);
  });

  it.each(Object.entries(POR_IDIOMA))('%s: ni los términos ni la app niegan que haya un servidor', (l, p) => {
    const NIEGA = /ning[uú]n servidor|sin servidor|servidor de usuarios|any server|no user server|nenhum servidor|sem servidor|servidor de usuários/i;
    const app = textos(DICTS[l]);
    const documentos = [...paginas(l), `docs/web/terminos.${l}.html`, 'docs/web/index.html',
      ...(l === 'es' ? ['docs/PRIVACIDAD.md', 'docs/TERMINOS.md'] : [])].map(plano);
    expect([...app, ...documentos].filter(t => NIEGA.test(t))).toEqual([]);
    expect((DICTS[l] as { account_delete: { kept_2: string } }).account_delete.kept_2).toMatch(p.purga);
  });

  // La fila diaria se purga por fecha: un día entero más la retención de 011b, unas 26 h.
  it.each(Object.entries(POR_IDIOMA))('%s: el plazo de los contadores de uso alcanza', (l, p) => {
    const corte = readFileSync(join(RAIZ, 'supabase', '011b_relay_rls_corte.sql'), 'utf8');
    expect(corte).toMatch(/set enforce = true, retention = interval '2 hours'/);
    for (const d of [`docs/web/privacidad.${l}.html`, ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : [])]) {
      expect(plano(d)).toMatch(p.contadores);
    }
  });

  it('el aviso de la app tampoco lo llama «último aviso»', () => {
    for (const [l, p] of Object.entries(POR_IDIOMA)) {
      const borrado = textos((DICTS[l] as { account_delete: unknown }).account_delete);
      expect(borrado.filter(t => p.falso.test(t))).toEqual([]);
    }
  });

  it('si el servidor manda avisos, la política no dice que no los manda', () => {
    const push = readFileSync(join(RAIZ, 'src', 'services', 'push', 'pushPorRpc.ts'), 'utf8');
    if (!/register_push/.test(push)) return;
    const politica = plano('docs/PRIVACIDAD.md');
    expect(politica).not.toMatch(/no las manda un servidor|no los tenemos/i);
    expect(politica).toMatch(/Firebase Cloud Messaging/);
  });
});

/** T-379 (QA) · Lo que faltaba decir y los dos datos que no coincidían con el código. */
describe('borrado y avisos: lo que QA ató al código', () => {
  const leer = (ruta: string) => readFileSync(join(RAIZ, ...ruta.split('/')), 'utf8');
  const plano = (ruta: string) => leer(ruta).replace(/<[^>]+>/g, ' ').replace(/\*\*/g, '').replace(/\s+/g, ' ');
  const IDIOMAS = {
    es: { sinTerminar: /no la desinstales ni entres con otra cuenta/, sesion: /tu sesión del buzón \(con tu mail/, sinPlazo: /queda en el servidor hasta que la borres de nuevo/ },
    en: { sinTerminar: /don't uninstall it or sign in with another account/, sesion: /your mailbox session \(with your email/, sinPlazo: /stays on the server until you delete it again/ },
    pt: { sinTerminar: /não desinstale o app nem entre com outra conta/, sesion: /sua sessão da caixa \(com seu e-mail/, sinPlazo: /fica no servidor até você apagá-la de novo/ },
  } as const;
  const documentos = (l: string) => [
    `docs/web/privacidad.${l}.html`, `docs/web/borrar-cuenta.${l}.html`, ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : []),
  ];

  it.each(Object.entries(IDIOMAS))('%s: dice cuándo la cuenta puede quedar sin borrar y qué guarda el teléfono', (l, p) => {
    for (const d of documentos(l)) {
      expect(plano(d)).toMatch(p.sinTerminar);
      expect(plano(d)).toMatch(p.sesion);
    }
    expect(plano(`docs/web/borrar-cuenta.${l}.html`)).toMatch(p.sinPlazo);
  });

  it.each(Object.keys(IDIOMAS))('%s: el aviso con la app cerrada se cita como lo manda el servidor', l => {
    const real = new RegExp(`${l}: \\{ title: '[^']*', body: '([^']*)' \\}`)
      .exec(leer('supabase/functions/_shared/pushLogic.ts'))![1]!;
    const citas = [`docs/web/privacidad.${l}.html`, ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : [])];
    for (const d of citas) {
      expect(plano(d)).toContain(real);
      expect(plano(d)).not.toMatch(/Hay novedades en tus grupos|something new in your groups|novidades nos seus grupos/);
    }
  });

  it('el plazo del freno de avisos es el que da el SQL: antigüedad más cada cuánto se limpia', () => {
    const sql = leer('supabase/013b_push_disparo.sql');
    const edad = Number(/last_sent_at < now\(\) - interval '(\d+) minutes';/.exec(sql)![1]);
    const cada = Number(/\*\/(\d+) \* \* \* \*/.exec(sql)![1]);
    for (const l of Object.keys(IDIOMAS)) {
      for (const d of [`docs/web/privacidad.${l}.html`, ...(l === 'es' ? ['docs/PRIVACIDAD.md'] : [])]) {
        expect(plano(d)).toMatch(new RegExp(`${edad + cada} (minutos|minutes)`));
      }
    }
  });
});

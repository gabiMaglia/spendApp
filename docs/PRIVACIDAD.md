# Política de privacidad — HushSplit

> **BORRADOR TÉCNICO — no publicar sin revisar.**
> Redactado el 2026-09-04 verificando el código, no de memoria: cada afirmación de acá se
> comprobó contra el esquema del relay (`supabase/001_mailbox.sql`, `007_ttl_cron.sql`), el
> armado del sobre (`src/sync/motor/relaySync.ts`), el cifrado (`src/sync/nucleo/envelopeCrypto.ts`) y los
> permisos del manifest generado.
>
> **No soy abogado.** Esto describe con precisión lo que la app hace; la forma legal —jurisdicción,
> derechos ARCO/GDPR, responsable de tratamiento, plazos formales— la tiene que revisar alguien
> que sí lo sea. Lo que sí garantizo es que **no promete nada que el código no cumpla**, que es
> exactamente el error que esta app ya cometió una vez (la pantalla de privacidad afirmaba tres
> cosas falsas hasta el 2026-09-02).

**Última actualización:** 29 de diciembre de 2026
**Contacto:** gab.maglia@gmail.com

---

## Lo corto

HushSplit funciona **en tu teléfono**. Tus gastos, tus grupos y tus contactos viajan **cifrados de punta a punta** entre los teléfonos de tu grupo, a
través de un buzón que no los puede abrir. La llave la tienen los teléfonos, nunca el servidor.

Del lado del servidor quedan esos paquetes cifrados, durante unos 30 días, y tu cuenta del buzón: si entrás
con Google o Apple, **tu mail y tu identificador de cuenta**. Si entrás como invitado, ni mail ni nombre:
sólo un identificador al azar que genera la app, el mismo con el que figurás en tus grupos, para poder suspender cuentas denunciadas.
Y si tenés activadas las notificaciones, la dirección de tu teléfono para mandarte un aviso que no dice qué
pasó ni quién lo hizo.

El servidor **no puede leer** qué hay en tus grupos, pero **sí puede deducir con quién los compartís**.
Más abajo contamos cómo.

(Corregido el 2026-09-29, auditoría pre-tiendas: esta sección decía que no teníamos tu mail, y
desde T-147-b la sesión del buzón con Google o Apple lo guarda en Supabase Auth.)

---

## Qué datos existen, y dónde

### En tu teléfono
- Tus gastos, grupos, pagos y movimientos personales.
- Tu nombre, tu foto de perfil y tus preferencias.
- Las claves criptográficas de tus grupos y la identidad de tu dispositivo.

Tus movimientos personales no salen del teléfono. Lo que compartís —los grupos con sus gastos y pagos, tu
nombre, tu foto y las claves que les pasás a tus contactos— sale cifrado, y nosotros no lo podemos
leer. La excepción es tu cuenta del buzón, más abajo: con Google incluye tu nombre y la dirección de tu
foto de Google. Si desinstalás la app sin exportar un respaldo, **se pierde**: no te lo podemos restaurar, porque no
tenemos la clave.

El archivo de respaldo (`.hushsplit`) incluye, en claro (sin cifrar), tus datos **y las claves
criptográficas de tus grupos** — es lo que le permite a otro teléfono, con el mismo Google o
Apple, seguir sincronizando después de restaurarlo. Guardalo como algo privado.

### En los teléfonos de la gente de tus grupos
Cuando compartís un grupo, los gastos de ese grupo —y tu nombre y tu foto— **quedan guardados en
el teléfono de cada integrante**. Es lo que hace que la app funcione sin conexión y también que
cada uno pueda ver el historial completo del grupo.

**Esto es importante y no lo podemos deshacer:** una vez que un dato llegó al teléfono de otra
persona, ni vos ni nosotros lo podemos borrar de ahí.

### En nuestro servidor de paso («el buzón»)
Para que dos teléfonos se sincronicen sin estar juntos, la app deja paquetes en un buzón
temporal. De cada paquete se guarda:

| Campo | Qué es |
|---|---|
| `topic` | Una etiqueta **derivada de la clave del grupo** (o de la que compartís con un contacto). No dice el nombre del grupo ni el de sus integrantes. |
| `payload` | El contenido, **cifrado**. La clave nunca sale de los teléfonos, así que el servidor no lo puede leer. En los paquetes de un grupo lo acompaña, sin cifrar, la clave pública con la que firma tu teléfono. |
| `sender` | Un identificador del dispositivo emisor. No es tu nombre ni tu mail, pero **es el mismo en todos tus grupos y contactos**. |
| `owner_tag` / `owner_proof` | Una marca que le permite al dispositivo emisor borrar sus propios paquetes (ADR-009). También es la misma en todos. |
| `ckey` | Una marca que dice qué paquete reemplaza a cuál. No revela qué parte del grupo es, pero permite contar cuántas hay y, en el buzón que compartís con un contacto, cuántas entregas de claves de grupo tiene. |
| `created_at` / `expires_at` | Cuándo llegó y cuándo caduca. |

**En los paquetes no va tu mail, tu nombre, tu foto ni ningún gasto en claro.**

**Lo que sí se puede deducir.** Quien administra el servidor, o quien lograra entrar en la base, no
puede leer tus gastos ni el nombre de tus grupos. Pero sí puede ver:

- qué grupos y contactos usa un mismo teléfono, y qué teléfonos comparten un grupo;
- si tenés activadas las notificaciones, en qué grupos está tu teléfono, aunque no mande nada;
- cuándo manda paquetes cada teléfono, cuántos y de qué tamaño;
- a qué cuenta del buzón corresponde esa actividad (con Google o Apple, eso incluye tu mail).

Es decir: puede saber **con quién** compartís grupos, no **qué** hay en ellos.
Ese identificador no cambia al borrar la cuenta: si después usás otra en el mismo teléfono, se puede
ver que es el mismo. Además, cuando la app se conecta, el servidor ve tu dirección IP, como cualquier
servicio de internet.

### Tu cuenta en el buzón (Supabase Auth)
- Con **Google o Apple**: tu mail, tu identificador en ese proveedor y lo que el proveedor incluye
  en el token (con Google, nombre y dirección de la foto).
- Como **invitado**: una cuenta anónima, sin mail ni nombre, con un identificador al azar que
  genera la app, el mismo con el que figurás en tus grupos, para poder suspender cuentas denunciadas.
- En los dos casos: la **clave pública** del dispositivo (`device_keys`), para que los grupos
  verifiquen la autoría, y **contadores de uso** por cuenta (`relay_quota*`) para frenar abusos,
  que se borran solos en menos de dos días.

Se usan sólo para que la sincronización funcione: no mandamos mails ni los compartimos.

Los paquetes **vencen a los 30 días y se borran solos, como mucho un día después**, hayan sido leídos o no
(la limpieza corre una vez por día).

Hay que decir algo más, porque es cierto: el buzón está abierto a la lectura para cualquiera que
conozca el `topic`. Eso significa que quien tiene o tuvo la clave de un grupo puede leer sus
paquetes. **Alguien de afuera no puede**, porque sin la clave el `topic` no se puede adivinar ni
el contenido descifrar.

### Cotizaciones de monedas
Si la app tiene que convertir entre monedas (porque tenés montos en más de una, o porque la moneda
en la que ves tus totales o la de tu presupuesto es otra), pide la tabla de cotizaciones del día a un
servicio público de terceros (`open.er-api.com`). Esa llamada **no manda ningún dato tuyo**: pide
la tabla completa del dólar contra todas las monedas, sin decir quién sos ni qué gastos tenés.
Como cualquier pedido a internet, ese servicio ve tu dirección IP.

**Si no hay nada que convertir, esa llamada no se hace.**

### Otros terceros
- **Supabase** aloja el buzón y las cuentas del buzón.
- **Cloudflare Turnstile**: si entrás como invitado, una verificación contra bots. Cloudflare ve tu
  IP y datos técnicos del navegador interno de la app.
- **Google**: al entrar con Google, la app descarga una vez tu foto de perfil desde sus servidores.
- **Expo** y, para entregarlos, **Apple Push Notification service** en iPhone y **Firebase Cloud
  Messaging** de Google en Android, si tenés activadas las notificaciones. Reciben la dirección de tu
  teléfono y el texto fijo del aviso; nunca el contenido de tus grupos.

### Avisos con la app cerrada
Sólo si tenés activadas las notificaciones, el servidor guarda el **registro de tu teléfono**: su
dirección de notificaciones (un token de Expo), las etiquetas de tus grupos —las mismas de los
paquetes— y el idioma del aviso. No lleva tu mail ni tu identificador, pero por las
etiquetas de tus grupos **se lo puede relacionar con tu cuenta**. Se borra al cerrar sesión o al
borrar la cuenta, y si no se renueva vence solo a los 30 días. Para frenar repeticiones y abusos se
anotan además la etiqueta del grupo, el dispositivo que publicó y la hora del último aviso (unos 15 minutos como máximo), un contador de altas por hora de tu cuenta (poco más de una hora) y el comprobante de
entrega de cada aviso (unas 24 horas).

---

## Iniciar sesión

Podés entrar con Google, con Apple o como invitado. Con Google o Apple llegan tu **identificador
de proveedor**, tu **mail** y —si lo compartís— tu **nombre y foto**. Se guardan en tu teléfono, para
saber que sos vos y para juntar tus cuentas si entrás con las dos, y el identificador y el mail
quedan además en la cuenta del buzón (ver arriba). No los usamos para contactarte.

---

## Permisos que pide la app, y para qué

| Permiso | Para qué | Cuándo |
|---|---|---|
| **Cámara** | Escanear el QR de un contacto y sacarle la foto a un recibo | Sólo cuando tocás esas funciones |
| **Fotos** | Elegir tu foto de perfil, con el selector del sistema (en Android no pide permiso de galería) | Sólo al elegirla |
| **Notificaciones** | Avisarte de gastos nuevos, comentarios, pagos, restauraciones e invitaciones. Se generan en tu teléfono al sincronizar; con la app cerrada, el servidor manda un único aviso sin detalle («Hay novedades en uno de tus grupos») | Si las aceptás |
| **Internet / estado de red** | Dejar y buscar paquetes en el buzón | Al sincronizar |

**La app NO pide micrófono, NO pide Bluetooth y NO pide ubicación.**

---

## Lo que NO hacemos

- **No hay publicidad** y no hay identificadores de publicidad.
- **No hay analítica**: no medimos qué pantallas ves ni cuánto usás la app.
- **No vendemos ni compartimos datos con nadie.**
- **No hay rastreo entre apps.**

---

## Borrar tu cuenta

Desde **Yo → Borrar cuenta** se borra, de tu teléfono:

- todos tus gastos, grupos, pagos y movimientos personales;
- tu perfil, tus preferencias y tus claves;
- el vínculo entre tus cuentas de Google y Apple, si lo habías hecho;
- los datos del invitado que sumaste a la cuenta.

Y del buzón se sacan **los paquetes que dejó este teléfono**, su registro de avisos y **tu cuenta del
buzón** (mail, identificador, clave pública y contadores; `supabase/012_borrar_mi_cuenta.sql`).
Con conexión suele hacerse en el momento. Si no hay conexión, o son demasiados envíos juntos, la app termina más tarde, cuando la abras. Tu cuenta del buzón se borra al final. Si la app te avisa que falta terminar, no la desinstales ni entres con otra cuenta: volvé a abrirla con conexión. Si no, la cuenta puede quedar sin borrar.

Al borrar la cuenta, el teléfono deja en el buzón una última copia cifrada de cada grupo. Lleva los gastos (también los que se repiten), los pagos, los comentarios y los integrantes que tenía. Lleva tu perfil ya como «Cuenta borrada», sin tu nombre, tu mail ni tu foto. Si un contacto tuyo entró a un grupo en los últimos 30 días, también le deja la clave de ese grupo, cifrada. Todo eso vence a los 30 días y se borra solo, como mucho un día después.

Si la app no logra enviar esa copia en 7 días distintos, aun teniendo conexión, borra la cuenta igual y te dice si pudo quedar algo sin limpiar. Para eso necesita conservar tu sesión. La espera por demasiados envíos juntos no cuenta. **Si volvés a entrar antes de que termine, el borrado se cancela** (lo ya borrado del
teléfono no vuelve). Si la sesión se perdió no podemos borrar la cuenta: la app te avisa y, si entrabas con Google o Apple, se
resuelve entrando de nuevo y borrándola otra vez. Si ya no tenés la app o no podés usarla, se pide por
mail desde la cuenta y se borra a mano en un máximo de 30 días.

Si en el teléfono queda otra cuenta o un invitado, se guarda en él durante 30 días una huella de la cuenta borrada (no su identificador ni tus datos), sólo para que tus grupos la sigan viendo como “Cuenta borrada”. Mientras el borrado no termina, tu teléfono guarda el identificador de la cuenta, tu sesión del buzón (con tu mail, si entraste con Google o Apple) y, cifrado, lo que falta enviar a tus grupos. Si el borrado se cancela o no se puede completar, la app sigue intentando ese envío cuando la abrís con una cuenta, hasta 30 días después de tu pedido. Después lo descarta.

**Lo que ese botón no puede borrar, y hay que decirlo claro:**

1. **Los gastos que ya están en el teléfono de tus grupos.** Son la contrapartida de deudas de
   otras personas: borrarlos les rompería las cuentas a ellos. Van a seguir viendo esos
   movimientos. Tu **nombre y tu foto sí desaparecen**: al borrar la cuenta se avisa a tus grupos,
   y la próxima vez que sincronicen (dentro de los 30 días) vas a figurar como «Cuenta borrada».
   Si se pierde la sesión, puede que tus grupos no reciban el aviso y sigan viendo tu nombre y tu foto; los paquetes del buzón vencen a los 30 días.
2. **Los paquetes que dejó otra instalación de la app.** Si reinstalaste, o si tenías la app en
   otro teléfono, esos paquetes ya no se pueden sacar desde acá: la llave que prueba que son tuyos
   vive en el teléfono que los dejó. **Vencen a los 30 días**, como todos.

**Cuánto queda guardado en el servidor:** los paquetes cifrados del buzón **vencen a los 30 días** de haber
llegado y se borran solos, como mucho un día después, se hayan leído o no, y no los podemos leer. Si la baja del registro de avisos
no llegó al servidor, ese registro vence también a los 30 días; lo que se anota para no repetir avisos
se borra en unas 24 horas.

Si no se pudo borrar tu cuenta de Google o Apple del buzón, queda en el servidor hasta que la borres de nuevo o nos lo pidas por mail. La cuenta de un invitado no tiene mail ni nombre, y también puede quedar en el servidor.

**Si tenías deudas abiertas**, borrar la cuenta no las cancela: los movimientos que las respaldan
siguen en los teléfonos de tu grupo. No los podemos borrar y no los borramos — son la cuenta de
otra persona.

Si ya no tenés la app o no podés usarla, escribinos a gab.maglia@gmail.com **desde el mail de tu cuenta** de Google o
Apple: borramos tu cuenta del buzón (mail, identificador, clave pública y contadores) en un máximo
de 30 días y te avisamos. Lo que está en tu teléfono o en los de tus grupos no lo podemos tocar.

---

## Cambios

Si esto cambia, cambia también la fecha de arriba. Si el cambio afecta a qué sale de tu teléfono,
lo vas a ver dentro de la app antes de que pase.

---

## Preguntas

gab.maglia@gmail.com

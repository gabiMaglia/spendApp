# contactos — el buzón personal de cada persona
Canal por contacto: tarjeta propia, reenvío de claves de grupo, avisos.
- `contactChannel`: tarjeta, anuncio, drenaje del buzón de contactos.
- `contactPeers`: registro local de contactos · `contactTopic`: topic y clave.
- `contactGroupKeyDrop`: entrega de la clave de un grupo a un contacto (ADR-013).
- `contactInvite` + `contactInviteEngine`: link de contacto de un solo uso (ADR-015).
- `motorDeContactos` (ex `relay/contactos`): orquestación con ritmo (`relayQueue`).
Usa el MISMO transporte y el mismo sobre que el núcleo, con otra clave.
Depende de: `store/*` (authStore, groupKeyStore, groupStore, identityStore, userStore), `adaptadores/supabase/relay`, `invitaciones/` (groupInvite, groupKeyOffers, keyConflictNotice), `motor/` (agendaDePublicacion, agendaDeDrenaje, cursor, pendingDrain). Lo usan: `confianza/`, `invitaciones/`, `motor/relayEngine.ts`.

**Hacia `contact-keys` (spec §7.3/§7.5).** Es el candidato más grande a
segundo paquete `@hushsplit/contact-keys` (identidad + canal QR + pineo +
entrega de claves): `contactTopic`/`groupKeyWrap` migran chico, `contactChannel`
es **medio-grande** porque mezcla canal + tarjeta con perfil de HushSplit +
adopción de ofertas — hay que partirlo primero (puerto Perfil).
**T-207 (ADR-019).** La tarjeta va firmada (`tarjetaFirmada`) y quien la recibe
(`recibirTarjeta`) comprueba la identidad contra `device_keys` (`comprobarTarjeta`).
Si no se puede, el contacto queda `porComprobar` y no se le entregan claves de grupo
hasta que la persona escanee su QR o confíe igual. Un registro sin ese campo es
confiable: así quedan los contactos de quien actualiza.
Si dos teléfonos dicen ser la misma persona y ninguno se comprueba, se guardan los
dos (`candidatas`) y ninguno recibe claves hasta que el registro o el QR diga cuál es.
Todo cambio de un contacto guardado pasa por `aplicar` (`candidatas.ts`): no armar el
registro a mano en otro lado. Si una tarjeta comprobada contradice a un contacto en el que ya
se confiaba, se avisa una vez por teléfono (`avisarSiContradice`) y las claves no se tocan. Una tarjeta dañada se descarta entera (`esTarjetaBienFormada`).

Leer: ADR-013, ADR-015, ADR-019, T-096, T-136, T-207. Tests: `contactos/__tests__`.

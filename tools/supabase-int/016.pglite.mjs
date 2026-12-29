/**
 * T-423 · Prueba 016 sin Docker, en un Postgres embebido (PGlite). Aplica las
 * migraciones del repo, abusa del buzón, deshace y vuelve a aplicar; las
 * consultas del instructivo se ejecutan tal como están escritas.
 * De Supabase imita sólo lo que las migraciones nombran (auth, realtime, cron,
 * vault, net): NO reemplaza a `scripts/supabase-int.sh 016`.
 *
 * PGlite no es dependencia del proyecto. Desde una carpeta temporal:
 *   npm i --ignore-scripts @electric-sql/pglite@0.3.16   # Postgres 17, como Supabase
 *   cp <repo>/tools/supabase-int/016.pglite.mjs . && node 016.pglite.mjs <repo>
 */
/* eslint-disable import/no-unresolved -- PGlite se instala aparte, ver arriba */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'fs';
const RAIZ=process.argv[2]??process.cwd();
const lee=f=>readFileSync(`${RAIZ}/supabase/${f}`,'utf8');
const db=new PGlite({extensions:{pgcrypto}});
let mal=0; const ok=(n,c,x='')=>{ if(!c) mal++; console.log(c?'ok  ':'MAL ',n,c?'':JSON.stringify(x)); };
const q=async(s,p)=>(await db.query(s,p)).rows;
await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema extensions; create extension pgcrypto schema extensions;
 create schema auth; create table auth.users(id uuid primary key); create table auth.identities(user_id uuid, provider_id text);
 create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
 create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
 grant usage on schema auth, public to anon, authenticated;
 alter default privileges in schema public grant all on tables to anon, authenticated;
 alter default privileges in schema public grant execute on functions to anon, authenticated;
 create schema realtime; create table realtime.messages(extension text, topic text); 
 create function realtime.topic() returns text language sql as $$ select ''::text $$;
 create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$ select $$;
 create schema cron; create table cron.job(jobname text primary key, schedule text, command text);
 create function cron.schedule(text,text,text) returns bigint language sql as $$ insert into cron.job values($1,$2,$3) on conflict(jobname) do update set command=$3; select 1::bigint $$;
 create function cron.unschedule(text) returns boolean language sql as $$ delete from cron.job where jobname=$1; select true $$;
 create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
 create schema net; create publication supabase_realtime;`);
// Lo que PGlite no trae: pg_cron, pg_net, vault. Se reemplazan por los de arriba.
const pega=async f=>{ let s=lee(f).replace(/create extension if not exists (pg_cron|pg_net|pgcrypto);/g,'')
  .replace(/if not exists \(select 1 from pg_extension where extname = '[a-z_]+'\)/g,'if false');
  try{ await db.exec(s);}catch(e){ await db.exec('rollback').catch(()=>{}); throw e; } };
for(const f of ['001_mailbox','002_error_clarity','003_device_keys','004_compaction','005_claves_por_owner','006_payload_limit','007_ttl_cron','008_owner_tag','009_owner_tag_only','010_ckey_compaction','011a_relay_rls_aditiva','011b_relay_rls_corte','012_borrar_mi_cuenta','013a_push_tablas','013b_push_disparo','015_baja_push_sin_sesion']) await pega(f+'.sql');
const falla=async p=>{try{await p;return null}catch(e){return e}};
let e=await falla(pega('016_tope_diario.sql'));
ok('sin 014 no se aplica y lo dice',/falta correr 014/.test(e?.message),e?.message);
ok('  y no deja nada a medias',(await q("select 1 from information_schema.columns where column_name='bytes_per_day'")).length===0);
await pega('014_buzon_topes.sql');
const def=async()=>(await q("select string_agg(pg_get_functiondef(oid),'' order by proname) d from pg_proc where proname in ('relay_enforce_quota','purge_relay_quota')"))[0].d;
const permisos=async()=>JSON.stringify(await q(`select p.oid::regprocedure::text f, r, has_function_privilege(r,p.oid,'execute') x from pg_proc p, unnest(array['anon','authenticated']) r where pronamespace='public'::regnamespace order by 1,2`)
  .then(async a=>[a,await q(`select c.relname, r, has_table_privilege(r,c.oid,'select, insert, update, delete') x from pg_class c, unnest(array['anon','authenticated']) r where relnamespace='public'::regnamespace and relkind='r' order by 1,2`)]));
const def14=await def(), perm14=await permisos();

const A='00000000-0000-0000-0000-00000000000a',B='00000000-0000-0000-0000-00000000000b',C='00000000-0000-0000-0000-00000000000c';
const MB=1048576;
const crear=async(...us)=>{for(const u of us)await q('insert into auth.users values($1) on conflict do nothing',[u])};
await crear(A,B,C);
let k=0;
/** `zona`: lo que PostgREST hace con el encabezado `Prefer: timezone=`. */
const publica=(uid,bytes,role='authenticated',zona='UTC')=>falla(db.transaction(async t=>{
  await t.query("select set_config('timezone',$1,true)",[zona]);
  await t.query("select set_config('request.jwt.claims',$1,true)",[uid?JSON.stringify({sub:uid,role}):'']);
  await t.exec('set local role '+role);
  await t.query("select * from public.publish_envelope($1,$2,'d_abc')",['t'+(++k),'x'.repeat(bytes)]);
}));
/** Cierra las ventanas de minuto y hora, como hace el reloj: queda sólo el día. */
const otraHora=()=>db.exec('delete from public.relay_quota');
const abuso=async(uid,mb,zona)=>{let n=0,err=null;for(;n<mb;n++){await otraHora();err=await publica(uid,MB-1000,'authenticated',zona);if(err)break;}return{n,err}};
const borrarCuenta=uid=>db.transaction(async t=>{await t.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:uid,role:'authenticated'})]);await t.query('select public.delete_my_account()')});

// QA, 2ª vuelta: si el dueño de la función no puede leer las cuentas, con 016 no publicaría nadie.
await db.exec('create role duenio; grant usage on schema auth to duenio');
const dueño=u=>db.exec(`alter function public.relay_enforce_quota() owner to ${u}`);
const SIN_LEER=[
  ['sin permiso de lectura','revoke select on auth.users from duenio','select 1'],
  ['con permiso pero con RLS que no saltea','grant select on auth.users to duenio; alter table auth.users enable row level security','alter table auth.users disable row level security'],
  ['sin acceso al esquema','grant select on auth.users to duenio; revoke usage on schema auth from duenio','grant usage on schema auth to duenio'],
];
/** Corre `f` con la función en manos de alguien que no puede leer `auth.users`. */
const sinLeer=async f=>{for(const [n,antes,despues] of SIN_LEER){await dueño('duenio');await db.exec(antes);await f(n);await db.exec(despues);await dueño('postgres');}};

let r=await abuso(A,80); ok('ANTES de 016: 80 MB en un día entran sin freno',r.n===80,r.n);
const sobres14=(await q('select count(*)::int n from public.envelopes'))[0].n;

// Las consultas del instructivo, tal cual.
const md=lee('016_instructivo.md'); const sql=[...md.matchAll(/```sql\n([\s\S]*?)```/g)].map(m=>m[1]);
const consulta=t=>{const c=sql.filter(x=>x.includes(t));ok(`instructivo: hay una consulta «${t}»`,c.length===1,c.length);return c[0]};
const PREVIA=consulta('se_puede_aplicar'),ACTIVO=consulta('tope_diario_activo'),TANTO=consulta('cuentas_cerca_del_tope'),CAMBIAR=consulta('update public.relay_quota_config'),SIGUE=consulta('sigue_el_tope_diario');
let p=(await q(PREVIA))[0]; ok('previa: con un día de 80 MB dice que NO',p.se_puede_aplicar===false,p); console.log('     ',p);
await db.exec('update public.relay_write_stats set bytes=3000000');
p=(await q(PREVIA))[0]; ok('previa: con uso normal dice que sí',p.se_puede_aplicar===true,p);
await sinLeer(async n=>{
  p=(await q(PREVIA))[0]; ok(`dueño ${n}: la previa dice que NO`,p.se_puede_aplicar===false&&p.puede_leer_cuentas===false,p);
  e=await falla(pega('016_tope_diario.sql')); ok('  016 no se aplica y dice por qué',/no puede leer auth\.users/.test(e?.message),e?.message);
  ok('  y queda todo como estaba',await def()===def14&&(await q("select 1 from information_schema.columns where column_name='bytes_per_day'")).length===0);
});
await db.exec('delete from public.relay_write_stats');
p=(await q(PREVIA))[0]; ok('previa: sin datos dice que sí, con 0 días',p.se_puede_aplicar===true&&Number(p.dias_medidos)===0,p);

await pega('016_tope_diario.sql'); await pega('016_tope_diario.sql');
ok('aplicada dos veces: verificación da true',(await q(ACTIVO))[0]?.tope_diario_activo===true&&(await q(ACTIVO)).length===1);
await sinLeer(async n=>{const v=(await q(ACTIVO))[0];ok(`dueño ${n}: la verificación da false`,v.tope_diario_activo===false&&v.puede_leer_cuentas===false,v)});
ok('  y con el dueño de siempre, true',(await q(ACTIVO))[0].tope_diario_activo===true);
ok('no borró sobres',(await q('select count(*)::int n from public.envelopes'))[0].n===sobres14);
ok('mismos permisos que antes',await permisos()===perm14);
ok('una sola versión de la función',(await q("select 1 from pg_proc where proname='relay_enforce_quota'")).length===1);
ok('quien ya había escrito hoy arranca de cero',(await q('select bytes from public.relay_quota_daily where uid=$1',[A]))[0].bytes===0);

r=await abuso(B,80); ok('abuso: corta cerca de 20 MB',r.n===20||r.n===19,r.n); console.log('      entraron',r.n,'sobres de 1 MB');
ok('  con el código que la app reconoce',r.err?.code==='PT429'&&/relay_quota_exceeded/.test(r.err.message),r.err);
ok('  y la pista del día',/diario/.test(r.err?.hint),r.err?.hint);
const bd=async u=>Number((await q('select bytes from public.relay_quota_daily where uid=$1 and day=current_date',[u]))[0].bytes);
const antes=await bd(B); await publica(B,MB-1000); ok('  un rechazo no suma ni deja sobre',await bd(B)===antes&&antes<=20971520);
ok('  lo chico que todavía entra, entra',(await publica(B,100))===null);
ok('otra cuenta no se entera',(await publica(C,1000))===null);
await q('update public.relay_quota_daily set day=day-1 where uid=$1',[B]); await otraHora();
ok('al día siguiente vuelve a publicar',(await publica(B,MB-1000))===null);
await db.exec('select public.purge_relay_quota()');
ok('la purga borra el día viejo (después de las 02 UTC) y no toca el de hoy',(await q('select count(*)::int n from public.relay_quota_daily where day=current_date'))[0].n===3);

await otraHora(); let n=0; for(;n<25;n++) if(e=await publica(C,10)) break;
ok('sigue el tope por minuto (20), con su pista',n===20&&/minuto/.test(e.hint),[n,e?.hint]);
// El diario vale lo mismo que el de la hora: para ver el de la hora hay que subirlo.
const diario=b=>q('update public.relay_quota_config set bytes_per_day=$1',[b]);
await diario(200*MB);
await otraHora(); for(n=0;n<25;n++){ await db.exec("delete from public.relay_quota where granularity='m'"); if(e=await publica(C,MB-1000)) break; }
ok('con el diario más alto, sigue el tope por hora (20 MB)',n>=19&&n<=20&&/minuto/.test(e?.hint),[n,e?.hint]);
await diario(20*MB);
await otraHora();
e=await publica(null,10,'anon'); ok('sin sesión sigue sin poder publicar',/permission denied/.test(e?.message),e?.message);
await db.exec('update public.relay_quota_config set bytes_per_day=1000'); e=await publica(A,2000);
ok('cambiar el tope vale en el momento',e?.code==='PT429');
await db.exec(CAMBIAR); ok('  el ejemplo del instructivo lo deja en 50 MB',Number((await q('select bytes_per_day b from public.relay_quota_config'))[0].b)===50*MB&&(await publica(A,2000))===null);
await db.exec('update public.relay_quota_config set bytes_per_day=20971520');
await pega('016_tope_diario.sql');
await q('update public.relay_quota_daily set bytes=1000 where uid=$1',[C]); // venía de llenar el tope
p=(await q(TANTO))[0]; ok('consulta de cada tanto',['OK','REVISAR'].includes(p.estado)&&Number(p.cuentas_cerca_del_tope)===0,p); console.log('     ',p);
await q('update public.relay_quota_daily set bytes=18000000 where uid=$1 and day=current_date',[C]);
ok('  cuenta a quien está cerca del tope',Number((await q(TANTO))[0].cuentas_cerca_del_tope)===1);
await borrarCuenta(C);
ok('borrar la cuenta borra su contador',(await q('select 1 from public.relay_quota_daily where uid=$1',[C])).length===0);

// QA, 1ª vuelta. 1) Borrar la cuenta y seguir con el mismo token.
const D='00000000-0000-0000-0000-00000000000d',E='00000000-0000-0000-0000-00000000000e',F='00000000-0000-0000-0000-00000000000f';
await crear(D,E,F);
let total=0; for(let i=0;i<3;i++){ total+=(await abuso(D,60)).n; await borrarCuenta(D).catch(()=>{}); }
ok('QA 1: borrar la cuenta no reinicia el tope (3 rondas)',total<=20,total+' MB');
e=await publica(D,10); ok('  la cuenta borrada no publica más, con 401',e?.code==='PT401',e?.code);
ok('  y no deja contadores a su nombre',(await q('select 1 from public.relay_quota where uid=$1 union all select 1 from public.relay_quota_daily where uid=$1',[D])).length===0);
// 2) La zona horaria la elige quien pide.
total=0; for(const z of ['UTC','Pacific/Kiritimati','Etc/GMT+12','Asia/Kolkata']) total+=(await abuso(E,60,z)).n;
ok('QA 2: cambiar de zona no da otro día',total<=20,total+' MB');
total=0; for(let i=0;i<3;i++){ total+=(await abuso(F,60,'<-20>+20')).n; await db.exec('select public.purge_relay_quota()'); }
ok('QA 2: ni la purga borra el día en curso',total<=20,total+' MB');
await crear(D); await otraHora(); await diario(200*MB); total=0;
for(const z of ['UTC','Asia/Kolkata','Asia/Kathmandu']) for(let i=0;i<30;i++){ await db.exec("delete from public.relay_quota where granularity='m'"); if(await publica(D,MB-1000,'authenticated',z)) break; total++; }
ok('QA 2: ni otra ventana de una hora',total<=20&&total>=19,total+' MB');
await diario(20*MB);
await q("delete from public.relay_write_stats"); await publica(A,10,'authenticated','Pacific/Kiritimati');
ok('  la estadística por día también es UTC',(await q("select 1 from public.relay_write_stats where day=(now() at time zone 'UTC')::date")).length===1);
await db.exec("set timezone='Pacific/Kiritimati'; select public.purge_relay_quota(); reset timezone");
ok('  la purga desde otra zona no borra el día en curso',(await q('select 1 from public.relay_quota_daily where uid=$1',[E])).length===1);
await db.exec('alter table public.envelopes disable trigger envelopes_a_quota');
ok('la verificación nota el trigger apagado',(await q(ACTIVO))[0].tope_diario_activo===false);
await db.exec('alter table public.envelopes enable trigger envelopes_a_quota');

await pega('014_buzon_topes.sql'); ok('re-pegar 014 la deshace, y la verificación lo dice',(await q(ACTIVO))[0].tope_diario_activo===false);
await otraHora(); ok('  y se puede publicar igual',(await publica(A,10))===null);
await pega('016_tope_diario.sql');

await pega('016_rollback.sql'); await pega('016_rollback.sql');
ok('vuelta atrás: cuota y purga idénticas a como estaban',await def()===def14);
ok('  consulta da false',(await q(SIGUE))[0].sigue_el_tope_diario===false);
ok('  sin columnas nuevas',(await q("select 1 from information_schema.columns where table_schema='public' and (column_name='bytes_per_day' or (table_name='relay_quota_daily' and column_name='bytes'))")).length===0);
ok('  mismos permisos',await permisos()===perm14);
await otraHora(); ok('  se puede publicar',(await publica(A,10))===null);
await pega('016_tope_diario.sql'); ok('y volver a aplicarla',(await q(ACTIVO))[0].tope_diario_activo===true);
console.log(mal?`\n${mal} MAL`:'\nTODO BIEN');
process.exitCode=mal?1:0;

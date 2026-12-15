/**
 * Mis entrenos · servidor (Cloudflare Worker)
 *
 * - Guarda los entrenos y objetivos de Álvaro en Cloudflare KV (clave "estado").
 * - Cada hora trae del Garmin las carreras y nadadas de los últimos días.
 * - Solo responde a quien envía el código de acceso (secreto APP_CODE).
 *
 * Secretos (se ponen en el panel de Cloudflare, nunca en el código):
 *   APP_CODE    código que Álvaro escribe una vez en la app
 *   GARMIN_KEY  clave personal de la API de Garmin Connect
 */

const GARMIN_BASE = 'https://personal.connectapi.garmin.com';
const GARMIN_TOKEN = '/personalapitoken-service/personal-api/personal-api-key/token';
const GARMIN_LISTA = '/activitylist-service/activities/search/activities';
const MAX_ENTRENOS = 3000;

export default {
  async fetch(req, env) {
    const cors = cabecerasCors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const url = new URL(req.url);
      if (url.pathname === '/' ) return json({ ok: true, app: 'Mis entrenos' }, 200, cors);
      if (!autorizado(req, env)) return json({ error: 'Código incorrecto' }, 401, cors);

      const ruta = req.method + ' ' + url.pathname;
      if (ruta === 'GET /api/datos') return json(await leer(env), 200, cors);
      if (ruta === 'POST /api/entreno') return json(await guardarEntreno(env, await req.json()), 200, cors);
      if (ruta === 'POST /api/entreno/borrar') return json(await borrarEntreno(env, await req.json()), 200, cors);
      if (ruta === 'PUT /api/objetivos') return json(await guardarObjetivos(env, await req.json()), 200, cors);
      if (ruta === 'POST /api/garmin') {
        await sincronizar(env, 30);
        return json(await leer(env), 200, cors);
      }
      return json({ error: 'No existe' }, 404, cors);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, e && e.status || 500, cors);
    }
  },

  async scheduled(_evento, env, ctx) {
    ctx.waitUntil(sincronizar(env, 7).catch(() => {}));
  }
};

/* ---------- Utilidades ---------- */

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors } });
}

function cabecerasCors(req, env) {
  const origen = req.headers.get('Origin') || '';
  const permitidos = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = permitidos.includes(origen) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origen);
  return {
    'Access-Control-Allow-Origin': ok ? origen : (permitidos[0] || ''),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function autorizado(req, env) {
  const esperado = String(env.APP_CODE || '');
  if (esperado.length < 6) return false;
  const h = req.headers.get('Authorization') || '';
  const dado = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (dado.length !== esperado.length) return false;
  let dif = 0;
  for (let i = 0; i < dado.length; i++) dif |= dado.charCodeAt(i) ^ esperado.charCodeAt(i);
  return dif === 0;
}

function fallo(msg, status) { const e = new Error(msg); e.status = status; return e; }

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const DEPORTES = ['run', 'swim', 'gym'];
const txt = (v, max) => String(v == null ? '' : v).slice(0, max);
const num = (v, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };

/* ---------- Datos ---------- */

const VACIO = () => ({
  data: [],
  goal: { run: { km: 8, pace: 5.5 }, swim: { m: 1500, p100: 2.2 }, gym: { txt: '' } },
  garmin: { estado: 'sin-clave', texto: 'Garmin aún no está conectado.' },
  rev: 1
});

async function leer(env) {
  const g = await env.DATOS.get('estado', 'json');
  return Object.assign(VACIO(), g || {});
}

async function escribir(env, est) {
  est.rev = (est.rev || 0) + 1;
  await env.DATOS.put('estado', JSON.stringify(est));
  return est;
}

function limpiarEntreno(x) {
  if (!x || !FECHA.test(x.d) || !DEPORTES.includes(x.s)) throw fallo('Entreno no válido', 400);
  const o = { d: x.d, s: x.s, min: num(x.min, 0, 1440) || 0 };
  const feel = num(x.feel, 1, 5); if (feel) o.feel = feel;
  if (x.s === 'run') { o.km = num(x.km, 0.01, 500); if (!o.km) throw fallo('Faltan los km', 400); o.ruta = txt(x.ruta, 80); }
  if (x.s === 'swim') { o.m = num(x.m, 1, 50000); if (!o.m) throw fallo('Faltan los metros', 400); o.ruta = txt(x.ruta, 80); }
  if (x.s === 'gym') {
    o.foco = txt(x.foco, 80) || 'Rutina';
    o.ex = (Array.isArray(x.ex) ? x.ex : []).slice(0, 30).map(e => ({
      e: txt(e.e, 60), p: txt(e.p, 30), k: txt(e.k, 20),
      d: num(e.d, 0, 200) || 0, t: Math.max(1, num(e.t, 1, 200) || 1)
    }));
    if (!o.ex.length) throw fallo('Faltan las series', 400);
  }
  if (x.gid) o.gid = txt(x.gid, 30);
  if (x.fc) o.fc = num(x.fc, 30, 250);
  if (x.fuente === 'garmin') o.fuente = 'garmin';
  return o;
}

async function guardarEntreno(env, x) {
  const o = limpiarEntreno(x);
  const est = await leer(env);
  const prev = est.data.find(e => e.d === o.d && e.s === o.s);
  if (prev) { if (prev.gid && !o.gid) { o.gid = prev.gid; o.fuente = 'garmin'; } if (prev.fc && !o.fc) o.fc = prev.fc; }
  est.data = est.data.filter(e => !(e.d === o.d && e.s === o.s)).concat(o).slice(-MAX_ENTRENOS);
  return escribir(env, est);
}

async function borrarEntreno(env, x) {
  if (!x || !FECHA.test(x.d) || !DEPORTES.includes(x.s)) throw fallo('Entreno no válido', 400);
  const est = await leer(env);
  const b = est.data.find(e => e.d === x.d && e.s === x.s);
  est.data = est.data.filter(e => e !== b);
  // Si venía del Garmin, recordamos no volver a traerlo.
  if (b && b.gid) est.ignorar = (est.ignorar || []).concat(b.gid).slice(-500);
  return escribir(env, est);
}

async function guardarObjetivos(env, g) {
  const est = await leer(env);
  if (g && g.run) { const km = num(g.run.km, 0.1, 500), pace = num(g.run.pace, 1, 30); if (km && pace) est.goal.run = { km, pace }; }
  if (g && g.swim) { const m = num(g.swim.m, 25, 50000), p100 = num(g.swim.p100, .5, 20); if (m && p100) est.goal.swim = { m, p100 }; }
  if (g && g.gym) est.goal.gym = { txt: txt(g.gym.txt, 120) };
  return escribir(env, est);
}

/* ---------- Garmin ---------- */

async function tokenGarmin(env, forzar) {
  if (!forzar) { const t = await env.DATOS.get('garmin_token'); if (t) return t; }
  if (!env.GARMIN_KEY) throw fallo('Falta la clave de Garmin', 400);
  const r = await fetch(GARMIN_BASE + GARMIN_TOKEN, { method: 'POST', headers: { Authorization: 'ApiKey ' + env.GARMIN_KEY } });
  if (r.status === 401 || r.status === 403) throw fallo('Garmin no acepta la clave: puede haber caducado. Hay que crear una nueva.', 502);
  if (!r.ok) throw fallo('Garmin respondió ' + r.status + ' al pedir permiso', 502);
  // Garmin puede devolver el permiso tal cual (texto) o dentro de un JSON.
  const crudo = (await r.text()).trim();
  let j = {};
  if (crudo.startsWith('{')) j = JSON.parse(crudo);
  else j = { access_token: crudo.replace(/^"|"$/g, '') };
  const tok = j.access_token || j.accessToken || j.token;
  if (!tok) throw fallo('Garmin no devolvió un permiso', 502);
  // Garmin dice que vale 24 h; lo guardamos 20 h para ir sobrados.
  let seg = 72000;
  let exp = j.expires_at || j.expiresAt;
  if (!exp) { try { let b = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; exp = JSON.parse(atob(b)).exp; } catch (e) { /* sin fecha: 20 h */ } }
  if (exp) { const ms = (exp > 1e12 ? exp : exp * 1000) - Date.now(); seg = Math.max(60, Math.min(72000, Math.floor(ms / 1000) - 300)); }
  await env.DATOS.put('garmin_token', tok, { expirationTtl: Math.max(60, seg) });
  return tok;
}

async function garminGet(env, ruta, params) {
  const q = new URLSearchParams(params).toString();
  const pedir = tok => fetch(GARMIN_BASE + ruta + '?' + q, {
    headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json', 'X-Garmin-Timezone': env.TIMEZONE || 'Europe/Madrid' }
  });
  let r = await pedir(await tokenGarmin(env, false));
  if (r.status === 401) r = await pedir(await tokenGarmin(env, true));
  if (r.status === 429) throw fallo('Garmin pide esperar un poco (demasiadas peticiones)', 502);
  if (!r.ok) throw fallo('Garmin respondió ' + r.status, 502);
  const t = await r.text();
  return t ? JSON.parse(t) : [];
}

function tipoDeporte(a) {
  const t = String((a.activityType && a.activityType.typeKey) || '').toLowerCase();
  if (t.includes('swim')) return 'swim';
  if (t.includes('run')) return 'run';
  return null; // el gimnasio se apunta a mano
}

function fechaLocal(d, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

async function sincronizar(env, dias) {
  const tz = env.TIMEZONE || 'Europe/Madrid';
  const est = await leer(env);
  if (!env.GARMIN_KEY) {
    est.garmin = { estado: 'sin-clave', texto: 'Garmin aún no está conectado.' };
    await env.DATOS.put('estado', JSON.stringify(est));
    return 0;
  }
  let cambios = 0;
  try {
    const lista = await garminGet(env, GARMIN_LISTA, {
      start: 0, limit: 100,
      startDate: fechaLocal(new Date(Date.now() - dias * 864e5), tz),
      endDate: fechaLocal(new Date(), tz)
    });
    const ignorar = new Set(est.ignorar || []);
    for (const a of Array.isArray(lista) ? lista : []) {
      const s = tipoDeporte(a);
      if (!s || !a.activityId) continue;
      const gid = String(a.activityId);
      if (ignorar.has(gid)) continue;
      const d = String(a.startTimeLocal || '').slice(0, 10);
      if (!FECHA.test(d)) continue;
      const dist = Number(a.distance) || 0, dur = Number(a.duration || a.movingDuration) || 0;
      if (!dist) continue;
      const g = { d, s, min: Math.round(dur / 60), gid, fuente: 'garmin' };
      if (s === 'run') g.km = Math.round(dist / 10) / 100;
      if (s === 'swim') g.m = Math.round(dist);
      if (a.averageHR) g.fc = Math.round(a.averageHR);
      const prev = est.data.find(e => e.gid === gid) || est.data.find(e => !e.gid && e.d === d && e.s === s);
      if (prev) {
        const antes = JSON.stringify(prev);
        Object.assign(prev, g);
        if (!prev.ruta) prev.ruta = txt(a.activityName, 80);
        if (JSON.stringify(prev) !== antes) cambios++;
      } else if (!est.data.some(e => e.d === d && e.s === s)) {
        est.data.push(Object.assign({ ruta: txt(a.activityName, 80) }, g));
        cambios++;
      }
    }
    est.garmin = { estado: 'ok', texto: 'Garmin al día', cuando: new Date().toISOString() };
  } catch (e) {
    est.garmin = { estado: 'error', texto: String(e.message || e), cuando: new Date().toISOString() };
    await env.DATOS.put('estado', JSON.stringify(est));
    throw e;
  }
  if (cambios) await escribir(env, est);
  else await env.DATOS.put('estado', JSON.stringify(est));
  return cambios;
}

// Conexión con el sistema de ventas (caja) de las sucursales.
// Uso: node ventas_pos.mjs explorar
//        node ventas_pos.mjs sincronizar [AAAA-MM-DD]
//   explorar: muestra SOLO la estructura de lo que devuelve la API (códigos HTTP, cantidades y nombres de campos).
//   sincronizar: trae las ventas de la caja (con talla, color y forma de pago de cada venta) al historial
//     (colección "hist", un documento por mes y sucursal). Sin fecha, rehace el mes actual y el anterior;
//     con fecha, rehace desde ese mes. El historial no descuenta stock: solo alimenta reportes y el asistente IA.
//   Nunca imprime montos, nombres ni datos de ventas: el repositorio es público y los registros de GitHub también.
//   Necesita VENTAS_USUARIO / VENTAS_CLAVE y, para sincronizar, SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
const API = process.env.VENTAS_API || 'https://redundant-lissie-sistemastarija-f43f7092.koyeb.app/api';
const SUCURSALES = { 1: 'tarija', 2: 'cochabamba', 3: 'santacruz' };

function forma(v, prof = 0) {
  if (Array.isArray(v)) return v.length ? `[${v.length}× ${forma(v[0], prof + 1)}]` : '[]';
  if (v && typeof v === 'object') {
    if (prof > 2) return '{…}';
    return '{' + Object.entries(v).map(([k, x]) => `${k}: ${forma(x, prof + 1)}`).join(', ') + '}';
  }
  return v === null ? 'null' : typeof v;
}

let usuarioId = null; // la app oficial envía el id del usuario con sesión iniciada (X-Usuario-Id / idUsuario)

async function pedir(ruta, { token, metodo = 'GET', cuerpo } = {}) {
  const h = { Accept: 'application/json' };
  if (usuarioId) { h.idUsuario = String(usuarioId); h['X-Usuario-Id'] = String(usuarioId); }
  if (cuerpo) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(API + ruta, { method: metodo, headers: h, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const txt = await r.text();
  let json = null;
  try { json = JSON.parse(txt); } catch { /* no es JSON */ }
  return { status: r.status, json, largo: txt.length };
}

const dia = (d) => new Date(d.getTime() - 4 * 3600000).toISOString().slice(0, 10);

async function login() {
  const username = process.env.VENTAS_USUARIO, password = process.env.VENTAS_CLAVE;
  if (!username || !password) throw new Error('Faltan los secretos VENTAS_USUARIO y VENTAS_CLAVE');
  const r = await pedir('/auth/login', { metodo: 'POST', cuerpo: { username, password } });
  if (r.status !== 200 || !r.json) throw new Error(`No se pudo iniciar sesión (HTTP ${r.status}). Revisa usuario y contraseña.`);
  usuarioId = r.json.id_usuario;
  console.log(`✔ sesión iniciada — rol: ${r.json.rol === 'ADMIN' ? 'ADMIN' : r.json.rol ? 'otro' : '?'}; respuesta: ${forma(Object.fromEntries(Object.keys(r.json).map((k) => [k, typeof r.json[k]])))}`);
  return r.json;
}

const mascara = (t) => String(t ?? '').replace(/\d/g, '#').slice(0, 200);

async function explorar() {
  const u = await login();
  const hoy = dia(new Date()), hace7 = dia(new Date(Date.now() - 7 * 86400000));
  const pruebas = [`/venta?idSucursal=1&fecha=${hace7}&fecha_fin=${hoy}`, `/venta?idSucursal=1&fecha=${hoy}`, `/venta?fecha=${hoy}`, '/venta?idSucursal=1'];
  for (const ruta of pruebas) {
    const v = await pedir(ruta, { token: u.token });
    const lineas = Array.isArray(v.json) ? v.json.reduce((s, x) => s + (x.detalle_venta || x.detalleVenta || []).length, 0) : '?';
    console.log(`${ruta.replace(/\d{4}-\d{2}-\d{2}/g, 'AAAA-MM-DD')} → HTTP ${v.status}, ${Array.isArray(v.json) ? v.json.length : '?'} ventas, ${lineas} líneas`);
    if (v.status >= 400) console.log('   error: ' + mascara(v.json ? JSON.stringify(v.json) : ''));
    else if (Array.isArray(v.json) && v.json[0]) console.log('   estructura: ' + forma(v.json[0]));
  }
  const ex = await pedir(`/dashboard/exportar-ventas?fechaInicio=${hace7}&fechaFin=${hoy}`, { token: u.token });
  const idv = Array.isArray(ex.json) && ex.json[0] ? ex.json[0].id_venta : null;
  console.log(`exportar-ventas (7 días) → HTTP ${ex.status}, ${Array.isArray(ex.json) ? ex.json.length : '?'} líneas`);
  if (idv) {
    const d = await pedir(`/venta/${idv}`, { token: u.token });
    console.log(`/venta/:id → HTTP ${d.status}; estructura: ${forma(d.json)}`);
    const det = d.json && (d.json.detalle_venta || d.json.detalleVenta);
    if (det && det[0]) console.log('   línea: ' + forma(det[0]));
  }
  const c = await pedir('/inventario/catalogo?idSucursal=1', { token: u.token });
  if (Array.isArray(c.json) && c.json[0]) {
    const d = await pedir(`/inventario/catalogo/${c.json[0].id_modelo}?idSucursal=1`, { token: u.token });
    const t = d.json && d.json.colores && d.json.colores[0] && d.json.colores[0].tallas;
    if (t && t[0]) console.log('catálogo → talla: ' + forma(t[0]));
  }
  const ie = await pedir('/dashboard/inventario-export?idSucursal=1', { token: u.token });
  console.log(`inventario-export → HTTP ${ie.status}, ${Array.isArray(ie.json) ? ie.json.length : '?'} filas; estructura: ${forma(Array.isArray(ie.json) ? ie.json[0] : ie.json)}`);
}


// ---------- sincronizar ----------
const CATS = { buzo: 'Buzo', hoddie: 'Hoodie', hoodie: 'Hoodie', polera: 'Polera', shorts: 'Shorts', short: 'Shorts',
  'pantalón': 'Pantalón', pantalon: 'Pantalón', chaqueta: 'Chaqueta', chaleco: 'Chaleco', polo: 'Polo', 'manga cero': 'Manga cero' };
// Mismas reglas que scripts/importar_inventario.py, para que los ids coincidan con los productos cargados
const slug = (x) => String(x).normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const categoria = (c) => { c = String(c || '').trim().replace(/\s+/g, ' '); return CATS[c.toLowerCase()] || (c.slice(0, 1).toUpperCase() + c.slice(1).toLowerCase()); };
const colorDe = (x) => { x = String(x || '').trim().toLowerCase().replace(/~/g, '').replace(/\s+/g, ' '); return x.slice(0, 1).toUpperCase() + x.slice(1); };
const tallaDe = (t) => { t = String(t ?? '').trim(); return /^\d+(\.0+)?$/.test(t) ? String(parseInt(t, 10)) : t; };
const pidDe = (modelo, marca, cat) => {
  modelo = String(modelo || '').trim().replace(/\s+/g, ' ').toUpperCase();
  cat = categoria(cat);
  return slug(`${modelo}-${String(marca || '').trim().toUpperCase()}-${cat === 'Hoodie' ? 'Hoddie' : cat}`);
};
// "2026-12-31T21:37:00" sin zona = hora de Bolivia (UTC-4)
const tsDe = (f) => { f = String(f); return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(f) ? f : f.replace(' ', 'T') + '-04:00'); };
const mesDe = (ts) => { const d = new Date(ts - 4 * 3600000); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function enParalelo(lista, n, fn) {
  const out = new Array(lista.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const k = i++; out[k] = await fn(lista[k]); } }));
  return out;
}

async function sincronizar(desdeArg) {
  const { createClient } = await import('@supabase/supabase-js');
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY');
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  await login();
  const ahora = new Date(Date.now() - 4 * 3600000);
  let desde;
  if (desdeArg && /^\d{4}-\d{2}(-\d{2})?$/.test(desdeArg)) desde = desdeArg.slice(0, 7) + '-01';
  else { const d = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth() - 1, 1)); desde = d.toISOString().slice(0, 10); }
  const hasta = ahora.toISOString().slice(0, 10);
  console.log(`Sincronizando desde ${desde.slice(0, 7)} hasta hoy`);

  // Variantes -> modelo, talla y color (del reporte de inventario de cada sucursal)
  const variantes = new Map();
  for (const id of Object.keys(SUCURSALES)) {
    const r = await pedir(`/dashboard/inventario-export?idSucursal=${id}`);
    if (r.status !== 200 || !Array.isArray(r.json)) throw new Error(`inventario-export HTTP ${r.status}`);
    for (const v of r.json) variantes.set(v.id_variante, { p: pidDe(v.nombre_modelo, v.marca, v.categoria), t: tallaDe(v.talla), c: colorDe(v.color) });
  }
  // Modelos (para ventas de variantes que ya no figuran en el inventario): nombre, marca y categoría por id_modelo
  const modelos = new Map();
  for (const v of (await pedir('/dashboard/inventario-export')).json || []) modelos.set(v.id_modelo, pidDe(v.nombre_modelo, v.marca, v.categoria));

  // Ficha completa de un modelo (incluye variantes sin stock): se recorre buscando objetos con id_variante
  const fichas = new Set();
  async function fichaModelo(idm) {
    if (fichas.has(idm)) return;
    fichas.add(idm);
    const rutas = [`/catalogo/modelo/${idm}`, ...Object.keys(SUCURSALES).map((id) => `/inventario/catalogo/${idm}?idSucursal=${id}`)];
    for (const ruta of rutas) {
      const r = await pedir(ruta);
      if (r.status !== 200 || !r.json) continue;
      const base = r.json;
      const pid = pidDe(base.nombre_modelo ?? base.nombreModelo ?? '', base.nombre_marca ?? base.nombreMarca ?? base.marca?.nombre ?? base.marca ?? '',
        base.nombre_categoria ?? base.nombreCategoria ?? base.categoria?.nombre ?? base.categoria ?? '');
      const p = modelos.get(idm) || pid;
      const nombre = (o, ...ks) => { for (const k of ks) { const x = o[k]; if (x != null && typeof x !== 'object') return x; if (x && typeof x === 'object' && (x.nombre ?? x.nombre_color ?? x.nombre_talla)) return x.nombre ?? x.nombre_color ?? x.nombre_talla; } return null; };
      const recorrer = (o, c, t) => {
        if (Array.isArray(o)) return o.forEach((x) => recorrer(x, c, t));
        if (!o || typeof o !== 'object') return;
        c = nombre(o, 'nombre_color', 'nombreColor', 'color') ?? c;
        t = nombre(o, 'nombre_talla', 'nombreTalla', 'talla') ?? t;
        const idv = o.id_variante ?? o.idVariante;
        if (idv != null && c != null && t != null && !variantes.has(idv)) variantes.set(idv, { p, t: tallaDe(t), c: colorDe(c) });
        for (const x of Object.values(o)) if (x && typeof x === 'object') recorrer(x, c, t);
      };
      recorrer(base, null, null);
    }
  }

  // Historial actual: se reutilizan las líneas de ventas ya traídas (no se vuelven a pedir)
  const { data: previos, error: e1 } = await sb.from('docs').select('id,data').eq('coleccion', 'hist');
  if (e1) throw new Error('hist: ' + e1.message);
  const yaTraidas = new Map();
  for (const d of previos || []) for (const t of d.data.tickets || []) if (t.v) yaTraidas.set(t.v, t.i);

  // Mes por mes: cada mes se guarda apenas se termina, así una corrida cortada no pierde lo ya traído
  const antes = new Map((previos || []).map((d) => [d.id, d.data]));
  const tot = (ts) => ts.reduce((s, t) => s + (t.n || 0), 0);
  let nuevas = 0, sinVariante = 0, lineas = 0, guardados = 0;
  for (let m = new Date(desde + 'T12:00:00Z'); m.toISOString().slice(0, 7) <= hasta.slice(0, 7); m.setUTCMonth(m.getUTCMonth() + 1)) {
    const mes = m.toISOString().slice(0, 7);
    const dias = [];
    for (let d = new Date(mes + '-01T12:00:00Z'); d.toISOString().slice(0, 7) === mes && d.toISOString().slice(0, 10) <= hasta; d.setUTCDate(d.getUTCDate() + 1)) dias.push(d.toISOString().slice(0, 10));
    const docs = new Map(); // "AAAAMM_sucursal" -> tickets
    for (const [id, suc] of Object.entries(SUCURSALES)) {
      // Día por día: pedir rangos largos hace que el servidor de la caja corte la respuesta (HTTP 504)
      const porDia = await enParalelo(dias, 4, async (f) => {
        for (let intento = 0; intento < 4; intento++) {
          const r = await pedir(`/venta?idSucursal=${id}&fecha=${f}&fecha_fin=${f}`);
          if (r.status === 200 && Array.isArray(r.json)) return r.json;
          await new Promise((ok) => setTimeout(ok, 2000 * (intento + 1)));
        }
        throw new Error(`/venta ${suc}: no respondió para un día`);
      });
      const vistos = new Set();
      const ventas = porDia.flat().filter((v) => v.estado_venta !== false && !vistos.has(v.id_venta) && vistos.add(v.id_venta));
      const detalles = await enParalelo(ventas, 6, async (v) => {
        const prev = yaTraidas.get(v.id_venta);
        if (prev && prev.every((l) => l[3] && l[3] !== '—')) return prev.map((l) => [...l]);
        nuevas++;
        for (let intento = 0; intento < 3; intento++) {
          const d = await pedir(`/venta/${v.id_venta}`);
          if (d.status === 200 && d.json) {
            return (d.json.detalle_venta || []).map((l) => {
              const va = variantes.get(l.id_variante);
              const p = va ? va.p : (modelos.get(l.id_modelo) || `modelo-${l.id_modelo}`);
              return [p, Number(l.cantidad) || 0, r2(l.precio_unitario), va ? va.t : '—', va ? va.c : '—', l.id_modelo, l.id_variante];
            });
          }
          await new Promise((ok) => setTimeout(ok, 1500 * (intento + 1)));
        }
        throw new Error(`No pude leer el detalle de una venta (${suc})`);
      });
      // Variantes agotadas no salen en el reporte de inventario: se buscan en la ficha completa del modelo
      const faltan = new Set();
      for (const i of detalles) for (const l of i) if (!l[3] || l[3] === '—') faltan.add(l[5]);
      faltan.delete(undefined);
      if (faltan.size) {
        await enParalelo([...faltan], 3, (idm) => fichaModelo(idm));
        for (const i of detalles) for (const l of i) {
          const va = l[6] != null && variantes.get(l[6]);
          if (va && (!l[3] || l[3] === '—')) { l[0] = va.p; l[3] = va.t; l[4] = va.c; }
        }
      }
      for (const i of detalles) for (const l of i) l.length = 5;
      ventas.forEach((v, k) => {
        const ts = tsDe(v.fecha_venta);
        const i = detalles[k];
        lineas += i.length;
        sinVariante += i.filter((l) => !l[3] || l[3] === '—').length;
        const b = r2(i.reduce((s, l) => s + l[1] * l[2], 0));
        const t = { ts, s: suc, v: v.id_venta, i, b, d: r2(v.descuento), n: r2(v.total),
          pg: { ef: r2(v.monto_efectivo), qr: r2(v.monto_qr), tj: r2(v.monto_tarjeta), gc: r2(v.monto_giftcard) } };
        const key = `${mesDe(ts)}_${suc}`;
        if (key.slice(0, 6) !== mes.replace('-', '')) return; // por si una venta cae al borde del mes
        if (!docs.has(key)) docs.set(key, []);
        docs.get(key).push(t);
      });
    }
    // Solo se reemplazan los meses que la caja devolvió; los demás meses del historial se conservan
    const filas = [...docs].map(([id, tickets]) => ({ coleccion: 'hist', id, data: { fuente: 'caja', actualizado: Date.now(), tickets: tickets.sort((a, b) => a.ts - b.ts) } }));
    if (!filas.length) { console.log(`  · ${mes}: sin ventas en la caja`); continue; }
    const { error } = await sb.from('docs').upsert(filas);
    if (error) throw new Error('hist: ' + error.message);
    guardados += filas.length;
    // Comparación con lo que había (solo porcentajes, sin montos)
    for (const f of filas.sort((a, b) => a.id.localeCompare(b.id))) {
      const a = antes.get(f.id);
      const cmp = a && a.fuente !== 'caja' && tot(a.tickets || []) ? ` — frente al Excel cargado antes: ${(((tot(f.data.tickets) / tot(a.tickets)) - 1) * 100).toFixed(2)}%` : '';
      console.log(`  ✔ ${f.id}${cmp}`);
    }
  }
  console.log(`✔ ${guardados} documentos (mes y sucursal) actualizados; ${nuevas} ventas nuevas; ${lineas ? ((1 - sinVariante / lineas) * 100).toFixed(1) : 100}% de las líneas con talla y color`);
}

const modo = process.argv[2] || 'explorar';
try {
  if (modo === 'explorar') await explorar();
  else if (modo === 'sincronizar') await sincronizar(process.argv[3]);
  else throw new Error('Modo desconocido: ' + modo);
} catch (e) {
  console.error('✖ ' + e.message);
  process.exit(1);
}

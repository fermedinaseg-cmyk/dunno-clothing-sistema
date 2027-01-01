// Conexión con el sistema de ventas (caja) de las sucursales.
// Uso: node ventas_pos.mjs explorar
//   Inicia sesión con VENTAS_USUARIO / VENTAS_CLAVE y muestra SOLO la estructura de lo que devuelve la API
//   (códigos HTTP, cantidades y nombres de campos). Nunca imprime montos, nombres ni datos de ventas:
//   el repositorio es público y los registros de GitHub Actions también.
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

const modo = process.argv[2] || 'explorar';
try {
  if (modo === 'explorar') await explorar();
  else throw new Error('Modo desconocido: ' + modo);
} catch (e) {
  console.error('✖ ' + e.message);
  process.exit(1);
}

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

async function pedir(ruta, { token, metodo = 'GET', cuerpo } = {}) {
  const h = { Accept: 'application/json' };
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
  console.log(`✔ sesión iniciada — rol: ${r.json.rol === 'ADMIN' ? 'ADMIN' : r.json.rol ? 'otro' : '?'}; respuesta: ${forma(Object.fromEntries(Object.keys(r.json).map((k) => [k, typeof r.json[k]])))}`);
  return r.json;
}

async function explorar() {
  const u = await login();
  const hoy = new Date(), hace7 = new Date(Date.now() - 7 * 86400000);
  for (const [id, suc] of Object.entries(SUCURSALES)) {
    const v = await pedir(`/venta?idSucursal=${id}&fecha=${dia(hace7)}&fecha_fin=${dia(hoy)}`, { token: u.token });
    const n = Array.isArray(v.json) ? v.json.length : '?';
    const items = Array.isArray(v.json) ? v.json.reduce((s, x) => s + (x.detalle_venta || x.detalleVenta || []).length, 0) : '?';
    console.log(`\n== ${suc}: /venta (últimos 7 días) → HTTP ${v.status}, ${n} ventas, ${items} líneas`);
    if (Array.isArray(v.json) && v.json[0]) console.log('   estructura: ' + forma(v.json[0]));
    const c = await pedir(`/inventario/catalogo?idSucursal=${id}`, { token: u.token });
    console.log(`   /inventario/catalogo → HTTP ${c.status}, ${Array.isArray(c.json) ? c.json.length : '?'} modelos`);
    if (Array.isArray(c.json) && c.json[0]) {
      console.log('   estructura: ' + forma(c.json[0]));
      const idm = c.json[0].idModelo ?? c.json[0].id_modelo;
      const d = await pedir(`/inventario/catalogo/${idm}?idSucursal=${id}`, { token: u.token });
      console.log(`   /inventario/catalogo/:id → HTTP ${d.status}; estructura: ${forma(d.json)}`);
    }
  }
  for (const ruta of ['/dashboard/exportar-ventas', '/dashboard/inventario-export/opciones']) {
    const r = await pedir(`${ruta}?fechaInicio=${dia(hace7)}&fechaFin=${dia(hoy)}`, { token: u.token });
    console.log(`\n${ruta} → HTTP ${r.status}; estructura: ${forma(Array.isArray(r.json) ? r.json.slice(0, 1) : r.json)}`);
  }
}

const modo = process.argv[2] || 'explorar';
try {
  if (modo === 'explorar') await explorar();
  else throw new Error('Modo desconocido: ' + modo);
} catch (e) {
  console.error('✖ ' + e.message);
  process.exit(1);
}

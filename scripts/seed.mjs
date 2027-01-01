// Carga los datos iniciales en Supabase: productos, inventario del 12 oct 2026,
// historial de ventas (jun-sep 2026) y las fotos.
// Es seguro ejecutarlo más de una vez (reemplaza, no duplica).
//
// Variables necesarias: SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY.
// Opciones: --sin-fotos  --sin-historial  --sin-inventario
import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { movimientosOtros, ajustarConteos } from './reconciliar.mjs';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.join(aqui, '..', 'seed');
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Faltan SUPABASE_URL y/o SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
const args = new Set(process.argv.slice(2));
const sb = createClient(url, key, { auth: { persistSession: false } });
const leer = (f) => JSON.parse(fs.readFileSync(path.join(raiz, f), 'utf8'));

async function leerColeccion(coleccion) {
  const filas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await sb.from('docs').select('id,data').eq('coleccion', coleccion).order('id').range(desde, desde + 999);
    if (error) throw new Error(`${coleccion}: ${error.message}`);
    filas.push(...data);
    if (data.length < 1000) break;
  }
  return filas;
}

// Los productos que ya existen conservan lo que editaste en el sistema (colores, guía de tallas,
// descripción, destacado, fotos nuevas...). Del archivo solo se actualizan el precio y se suman
// los colores y fotos que falten.
function fusionarProducto(actual, nuevo) {
  const d = { ...actual, precio: nuevo.precio, activo: true };
  if (/^hoddie$/i.test(String(d.categoria || '').trim())) d.categoria = 'Hoodie';
  d.modelo = String(d.modelo || '').replace(/hoddie/gi, (m) => (m === m.toUpperCase() ? 'HOODIE' : 'Hoodie'));
  if (!d.corte && nuevo.corte) d.corte = nuevo.corte;
  d.fotos = [...(actual.fotos || [])];
  d.fc = [...(actual.fc || [])];
  // Solo se suman los colores que faltan (con su foto). Las fotos que quitaste o cambiaste no vuelven.
  (nuevo.fc || []).forEach((x) => {
    if (d.fc.some((y) => y.c === x.c)) return;
    d.fc.push(x);
    if (x.f && !d.fotos.includes(x.f)) d.fotos.push(x.f);
  });
  if (!d.fotos.length && !(actual.fotos || []).length && !(actual.fc || []).length) d.fotos = [...(nuevo.fotos || [])];
  if (!d.fotos.length) delete d.fotos;
  if (!d.fc.length) delete d.fc;
  return d;
}

async function subirDocs(coleccion, lista) {
  for (let i = 0; i < lista.length; i += 50) {
    const filas = lista.slice(i, i + 50).map((d) => ({ coleccion, id: d.id, data: d.data }));
    const { error } = await sb.from('docs').upsert(filas);
    if (error) throw new Error(`${coleccion}: ${error.message}`);
  }
  console.log(`✔ ${coleccion}: ${lista.length} documentos`);
}

async function subirFotos() {
  const dir = path.join(raiz, 'fotos');
  const archivos = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg'));
  let hechas = 0;
  const cola = [...archivos];
  const trabajador = async () => {
    while (cola.length) {
      const f = cola.pop();
      const { error } = await sb.storage.from('fotos').upload('seed/' + f, fs.readFileSync(path.join(dir, f)), {
        contentType: 'image/jpeg', upsert: true, cacheControl: '31536000',
      });
      if (error) throw new Error(`foto ${f}: ${error.message}`);
      if (++hechas % 50 === 0) console.log(`  fotos ${hechas}/${archivos.length}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, trabajador));
  console.log(`✔ fotos: ${archivos.length} subidas`);
}

try {
  // Verifica que el esquema ya esté creado
  const { error: e0 } = await sb.from('docs').select('id').limit(1);
  if (e0) throw new Error('No encuentro la tabla "docs". Primero ejecuta supabase/schema.sql en el SQL Editor. (' + e0.message + ')');
  if (!args.has('--sin-fotos')) await subirFotos();
  const actuales = new Map((await leerColeccion('products')).map((r) => [r.id, r.data]));
  const productos = leer('products.json').map((p) => (actuales.has(p.id) ? { id: p.id, data: fusionarProducto(actuales.get(p.id), p.data) } : p));
  // Cambios de fotos: se aplican solo si esa foto sigue siendo la original (así no pisan lo que cambies en el sistema)
  const cambios = fs.existsSync(path.join(raiz, 'cambios-fotos.json')) ? leer('cambios-fotos.json') : [];
  let aplicados = 0;
  for (const c of cambios) {
    const prod = productos.find((x) => x.id === c.p);
    const e = prod && (prod.data.fc || []).find((x) => x.c === c.c);
    if (!e || e.f !== c.antes) continue;
    e.f = c.f;
    prod.data.fotos = (prod.data.fotos || []).map((f) => (f === c.antes ? c.f : f));
    aplicados++;
  }
  if (cambios.length) console.log(`  cambios de fotos aplicados: ${aplicados} de ${cambios.length}`);
  // Diseños renombrados en el sistema de caja: solo si el nombre sigue siendo el anterior
  const renombres = fs.existsSync(path.join(raiz, 'renombres.json')) ? leer('renombres.json') : [];
  for (const r of renombres) {
    const prod = productos.find((x) => x.id === r.p);
    if (prod && prod.data.modelo === r.antes) { prod.data.modelo = r.modelo; console.log(`  renombrado ${r.antes} -> ${r.modelo}`); }
  }
  await subirDocs('products', productos);
  if (!args.has('--sin-inventario')) {
    const conteos = leer('entries.json');
    // Ajusta el conteo para no descontar dos veces lo que ya se registró en el sistema hasta la fecha del conteo
    const corte = Math.min(...conteos.map((e) => e.data.ts));
    const otros = movimientosOtros({ entradas: await leerColeccion('entries'), ventas: await leerColeccion('sales'), pedidos: await leerColeccion('orders') }, corte);
    const nuevas = ajustarConteos(conteos, otros);
    console.log(`  conteo al ${new Date(corte).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}; ajuste por ${otros.size} combinaciones con movimientos previos`);
    await subirDocs('entries', nuevas);
    // El inventario nuevo reemplaza a los conteos anteriores (ids que empiezan con "inv-"), para no duplicar stock
    const { data: previos } = await sb.from('docs').select('id').eq('coleccion', 'entries').like('id', 'inv-%');
    const sobran = (previos || []).map((d) => d.id).filter((id) => !nuevas.some((n) => n.id === id));
    if (sobran.length) {
      const { error } = await sb.from('docs').delete().eq('coleccion', 'entries').in('id', sobran);
      if (error) throw new Error('entries: ' + error.message);
      console.log(`✔ entries: ${sobran.length} conteos anteriores reemplazados`);
    }
  }
  if (!args.has('--sin-historial')) {
    // Los meses que ya vienen de la caja (sincronizados con talla y color) no se pisan con el Excel
    const { data: deCaja } = await sb.from('docs').select('id').eq('coleccion', 'hist').eq('data->>fuente', 'caja');
    const caja = new Set((deCaja || []).map((d) => d.id));
    const hist = leer('hist.json').filter((h) => !caja.has(h.id));
    if (caja.size) console.log(`  historial: ${caja.size} meses ya sincronizados con la caja, se conservan`);
    await subirDocs('hist', hist);
    // Aviso si el sistema ya tiene ventas registradas en los meses del historial (se contarían dos veces en reportes)
    const meses = new Set(hist.map((h) => h.id));
    const mes = (ts) => { const d = new Date(ts - 4 * 3600000); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
    const dobles = (await leerColeccion('sales')).filter((v) => !v.data.anulada && !v.data.online && meses.has(`${mes(v.data.ts)}_${v.data.sucursal}`));
    console.log(`  ventas del sistema en meses del historial: ${dobles.length}`);
  }
  // Ajustes de la tienda online: solo se crean si todavía no existen (no pisa lo que ya configuraste)
  const { data: yaHay } = await sb.from('docs').select('id').eq('coleccion', 'settings').eq('id', 'tienda').maybeSingle();
  if (!yaHay) await subirDocs('settings', [{ id: 'tienda', data: leer('settings.json') }]);
  else console.log('✔ settings: ya existían, se conservan');
  console.log('Listo. Ya puedes entrar al sistema.');
} catch (e) {
  console.error('✖ ' + e.message);
  process.exit(1);
}

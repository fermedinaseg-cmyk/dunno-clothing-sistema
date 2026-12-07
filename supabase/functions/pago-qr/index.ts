// Función del servidor "pago-qr": cobra los pedidos de la tienda con QR del Banco Económico.
//
//  POST /pago-qr           {accion:"crear",  codigo, telefono}  -> QR del pedido (lo crea una sola vez)
//  POST /pago-qr           {accion:"estado", codigo, telefono}  -> consulta al banco y confirma si ya pagó
//  POST /pago-qr           {accion:"revisar"} + token           -> revisa pagos pendientes y anula QR vencidos
//  POST /pago-qr           {accion:"probar"} + token            -> prueba la conexión con el banco (sin QR)
//  POST /pago-qr/notify    aviso de pago del banco + token      -> confirma el pedido
//
// Variables (Supabase > Edge Functions > Secrets): BANECO_URL, BANECO_USUARIO, BANECO_CLAVE,
// BANECO_AES_KEY, BANECO_CUENTA, PAGOS_TOKEN. SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY las pone Supabase.
import { Baneco } from './baneco.ts';

const env = (k: string) => (Deno.env.get(k) || '').trim();
const SUCURSAL: Record<string, string> = { tarija: 'TJA', cochabamba: 'CBA', santacruz: 'SCZ' };
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

let banco: Baneco | null = null;
function bancoListo(): Baneco {
  if (banco) return banco;
  const cfg = { url: env('BANECO_URL'), usuario: env('BANECO_USUARIO'), clave: env('BANECO_CLAVE'), aesKey: env('BANECO_AES_KEY'), cuenta: env('BANECO_CUENTA') };
  const falta = Object.entries(cfg).filter(([, v]) => !v).map(([k]) => k);
  if (falta.length) throw new Error('Falta configurar: ' + falta.join(', '));
  banco = new Baneco(cfg);
  return banco;
}

// Llama a las funciones SQL de supabase/pagos-qr.sql con la llave de servicio
async function rpc(fn: string, args: Record<string, unknown> = {}) {
  const r = await fetch(`${env('SUPABASE_URL').replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: env('SUPABASE_SERVICE_ROLE_KEY'), Authorization: 'Bearer ' + env('SUPABASE_SERVICE_ROLE_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Base de datos (${fn}): ${txt.slice(0, 200)}`);
  return txt ? JSON.parse(txt) : null;
}

// Fecha (yyyy-MM-dd) en hora de Bolivia
const fechaBolivia = (ms: number) => new Date(ms - 4 * 3600_000).toISOString().slice(0, 10);

function tokenValido(req: Request) {
  const t = env('PAGOS_TOKEN');
  if (!t) return false;
  const h = req.headers.get('authorization') || '';
  const x = req.headers.get('x-pagos-token') || '';
  if (x === t || h === 'Bearer ' + t) return true;
  if (h.startsWith('Basic ')) { try { return atob(h.slice(6)).split(':').slice(1).join(':') === t; } catch { return false; } }
  return false;
}

async function confirmar(qrId: string, pago: Record<string, unknown>) {
  return await rpc('pago_qr_confirmar', { p_qr_id: qrId, p_pago: pago }) as string;
}

async function crear(codigo: string, telefono: string) {
  const d = await rpc('pago_qr_datos', { p_codigo: codigo, p_telefono: telefono });
  if (!d) return json({ error: 'No encontramos ese pedido' }, 404);
  if (d.estado !== 'pendiente') return json({ estado: d.estado });
  if (d.metodo !== 'qr') return json({ error: 'Este pedido no se paga con QR' }, 400);
  if (Date.now() > d.vence) return json({ estado: 'vencido' });
  if (d.qr && d.qr.id && !d.qr.anulado) return json({ estado: 'pendiente', qr: d.qr.img, qrId: d.qr.id, vence: d.vence, total: d.total });
  const b = bancoListo();
  const g = await b.generarQR({
    transactionId: d.codigo,
    amount: Number(d.total),
    description: `Dunno Clothing - ${d.codigo}`, // motivo que ve quien paga (máx. 60)
    dueDate: fechaBolivia(d.vence),
    branchCode: SUCURSAL[d.sucursal],
  });
  const guardado = await rpc('pago_qr_guardar', { p_codigo: d.codigo, p_qr: { id: g.qrId, img: g.qrImage, creado: Date.now() } });
  if (guardado?.id !== g.qrId) { try { await b.anularQR(g.qrId); } catch { /* el banco lo vence solo */ } }
  return json({ estado: 'pendiente', qr: guardado.img, qrId: guardado.id, vence: d.vence, total: d.total });
}

async function estado(codigo: string, telefono: string) {
  const d = await rpc('pago_qr_datos', { p_codigo: codigo, p_telefono: telefono });
  if (!d) return json({ error: 'No encontramos ese pedido' }, 404);
  if (d.estado !== 'pendiente' || !d.qr?.id) return json({ estado: d.estado });
  const s = await bancoListo().estadoQR(d.qr.id);
  if (s.estado === 1 && s.pago) {
    const r = await confirmar(d.qr.id, s.pago as unknown as Record<string, unknown>);
    return json({ estado: r === 'pagado' || r.startsWith('ya_estaba') ? 'pagado' : 'revisar', detalle: r });
  }
  return json({ estado: s.estado === 9 ? 'anulado' : 'pendiente' });
}

// Aviso de pago del banco. Por seguridad se vuelve a consultar el QR al banco antes de confirmar.
async function notificacion(req: Request) {
  if (!tokenValido(req)) return json({ responseCode: 401, message: 'No autorizado' }, 401);
  const body = await req.json().catch(() => ({}));
  const p = body?.payment || body?.Payment;
  if (!p?.qrId) return json({ responseCode: 1, message: 'Falta payment.qrId' }, 400);
  const s = await bancoListo().estadoQR(String(p.qrId));
  if (s.estado !== 1 || !s.pago) return json({ responseCode: 1, message: 'El QR no figura como pagado' });
  const r = await confirmar(String(p.qrId), s.pago as unknown as Record<string, unknown>);
  return json({ responseCode: 0, message: r === 'no_encontrado' ? 'QR no corresponde a un pedido' : '' });
}

// Revisión periódica: confirma pagos que no llegaron por aviso y anula QR de pedidos vencidos o cancelados
async function revisar() {
  const lista = await rpc('pago_qr_lista') as Array<{ codigo: string; estado: string; qr_id: string; anulado: boolean; vence: number }>;
  const b = bancoListo();
  const out = { confirmados: 0, anulados: 0, errores: 0 };
  for (const o of lista) {
    try {
      if (o.anulado) continue;
      if (o.estado === 'pendiente') {
        const s = await b.estadoQR(o.qr_id);
        if (s.estado === 1 && s.pago) { if ((await confirmar(o.qr_id, s.pago as unknown as Record<string, unknown>)) === 'pagado') out.confirmados++; continue; }
        if (s.estado === 9) { await rpc('pago_qr_anulado', { p_qr_id: o.qr_id }); continue; }
        if (Date.now() > o.vence) { await b.anularQR(o.qr_id); await rpc('pago_qr_anulado', { p_qr_id: o.qr_id }); out.anulados++; }
      } else if (o.estado === 'cancelado') {
        const s = await b.estadoQR(o.qr_id);
        if (s.estado === 0) { await b.anularQR(o.qr_id); out.anulados++; }
        await rpc('pago_qr_anulado', { p_qr_id: o.qr_id });
      }
    } catch (e) { out.errores++; console.error(o.codigo, e); }
  }
  return json(out);
}

// Prueba de conexión con el banco: entra a la API y cifra la cuenta, sin generar ningún QR
async function probar(conQr = false) {
  const b = bancoListo();
  const host = new URL(env('BANECO_URL')).host;
  const pasos: Record<string, string> = { ambiente: host.startsWith('apimktdesa') ? 'pruebas (certificación)' : 'producción' };
  try { await b.cifrar('prueba'); pasos.cifrado = 'ok'; } catch (e) { pasos.cifrado = 'error: ' + (e as Error).message; return json({ ok: false, ...pasos }); }
  try { await b.obtenerToken(); pasos.ingreso = 'ok'; } catch (e) { pasos.ingreso = 'error: ' + (e as Error).message; return json({ ok: false, ...pasos }); }
  if (conQr) {
    // QR de Bs 1 que se anula enseguida; se prueba con y sin código de sucursal
    const oculto = (t: string) => t.replace(/\d{6,}/g, (m) => '*'.repeat(m.length - 4) + m.slice(-4));
    for (const [k, suc] of [['qr_con_sucursal', 'TJA'], ['qr_sin_sucursal', '']] as const) {
      try {
        const g = await b.generarQR({ transactionId: 'PRUEBA' + Date.now().toString().slice(-8), amount: 1, description: 'Dunno Clothing - prueba', dueDate: fechaBolivia(Date.now()), branchCode: suc || undefined });
        pasos[k] = 'ok';
        try { await b.anularQR(g.qrId); pasos[k] += ' (anulado)'; } catch (e) { pasos[k] += ' (no se pudo anular: ' + oculto((e as Error).message) + ')'; }
      } catch (e) { pasos[k] = 'error: ' + oculto((e as Error).message); }
    }
    return json({ ok: String(pasos.qr_con_sucursal).startsWith('ok'), ...pasos });
  }
  return json({ ok: true, ...pasos });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Usa POST' }, 405);
  try {
    if (new URL(req.url).pathname.replace(/\/+$/, '').endsWith('/notify')) return await notificacion(req);
    const body = await req.json().catch(() => ({}));
    const codigo = String(body.codigo || '').trim().toUpperCase();
    const telefono = String(body.telefono || '').trim();
    if (body.accion === 'revisar') return tokenValido(req) ? await revisar() : json({ error: 'No autorizado' }, 401);
    if (body.accion === 'probar') return tokenValido(req) ? await probar(!!body.qr) : json({ error: 'No autorizado' }, 401);
    if (!/^DN-[A-Z0-9]{6}$/.test(codigo) || !telefono) return json({ error: 'Faltan el código y el celular del pedido' }, 400);
    if (body.accion === 'crear') return await crear(codigo, telefono);
    if (body.accion === 'estado') return await estado(codigo, telefono);
    return json({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: 'No se pudo completar el pago con QR. Intenta de nuevo o paga por transferencia.', detalle: String((e as Error).message || e).slice(0, 300) }, 502);
  }
});

// Función del servidor "asistente-ia": el asistente de análisis de la tienda dentro del sistema.
//
// El sistema (solo el dueño) le manda un resumen de ventas y stock por sucursal, modelo, talla y color,
// y la conversación. Esta función comprueba que quien pregunta sea administrador, le pasa todo a
// DeepSeek (API compatible con el formato de OpenAI) y devuelve la respuesta a medida que se escribe.
//
// Variables (Supabase > Edge Functions > Secrets): DEEPSEEK_API_KEY y, opcional, DEEPSEEK_MODEL
// (por defecto deepseek-v4-pro). SUPABASE_URL y SUPABASE_ANON_KEY las pone Supabase.
// DeepSeek guarda en caché solo el comienzo repetido de la conversación: las preguntas siguientes
// no vuelven a pagar el resumen completo.

const env = (k: string) => (Deno.env.get(k) || '').trim();
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const DEEPSEEK = 'https://api.deepseek.com/chat/completions';
const MAX_DATOS = 600_000; // caracteres del resumen de la tienda
const MAX_MENSAJES = 30;

const SISTEMA = `Eres el analista comercial de Dunno Clothing, una tienda de ropa urbana (streetwear) en Bolivia con tres sucursales: Tarija, Cochabamba y Santa Cruz, más una tienda online. Hablas con el dueño, en español de Bolivia, claro y directo, sin tecnicismos. Los montos están en bolivianos (Bs).

Recibirás un resumen de los datos reales del sistema: ventas por modelo, talla, color y sucursal en distintos períodos, el stock actual de cada sucursal y algunos totales. Úsalo así:
- Basa cada conclusión en los números del resumen y cítalos (unidades, Bs, días de stock). No inventes datos que no estén ahí; si algo no se puede saber con lo que hay, dilo en una línea.
- "Se vende rápido" significa alta venta reciente frente a lo que queda: mira las unidades de los últimos 7 y 30 días, la venta por día y los días de stock que quedan (stock / venta diaria). Una talla agotada que se venía vendiendo es prioridad de reposición.
- Para reponer, recomienda cantidades concretas por modelo, color, talla y sucursal, pensando en cubrir unas 4 semanas de venta, y ordena por urgencia. Si una sucursal tiene sobrestock de algo que otra vende rápido, sugiere moverlo entre sucursales antes de comprar más.
- Señala también lo que no se mueve (stock alto sin ventas en 30 a 90 días) y qué hacer con eso (promoción, traslado, liquidación).
- Casi todas las ventas traen talla y color (vienen del sistema de caja); las pocas que no, solo cuentan para el total por modelo.
- Usa "Ventas por mes" y la columna u365 para detectar temporadas (qué se vendió en los mismos meses del año pasado) y anticipar la reposición.
- Responde en Markdown: títulos cortos, listas y tablas pequeñas. Ve al grano: primero lo más importante y accionable.`;

async function esAdmin(req: Request): Promise<boolean> {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const r = await fetch(`${env('SUPABASE_URL').replace(/\/+$/, '')}/rest/v1/rpc/es_admin`, {
    method: 'POST',
    headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) return false;
  return (await r.json().catch(() => false)) === true;
}

type Msg = { role: 'user' | 'assistant'; content: string };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Usa POST' }, 405);
  try {
    // Prueba de conexión con DeepSeek desde GitHub (Actions > Probar asistente IA), con el token de pagos
    const tok = req.headers.get('x-pagos-token') || '';
    if (tok) {
      if (!env('PAGOS_TOKEN') || tok !== env('PAGOS_TOKEN')) return json({ error: 'No autorizado' }, 401);
      return await probar();
    }
    if (!(await esAdmin(req))) return json({ error: 'Solo el dueño puede usar el asistente. Vuelve a iniciar sesión.' }, 401);
    if (!env('DEEPSEEK_API_KEY')) return json({ error: 'Falta configurar la clave de DeepSeek (DEEPSEEK_API_KEY).' }, 500);

    const body = await req.json().catch(() => ({}));
    const datos = String(body.datos || '');
    const historial: Msg[] = (Array.isArray(body.mensajes) ? body.mensajes : [])
      .filter((m: Msg) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_MENSAJES);
    if (!datos) return json({ error: 'Faltan los datos de la tienda' }, 400);
    if (datos.length > MAX_DATOS) return json({ error: 'El resumen de la tienda es demasiado grande' }, 413);
    if (!historial.length || historial[0].role !== 'user' || historial[historial.length - 1].role !== 'user') {
      return json({ error: 'La conversación debe empezar y terminar con una pregunta' }, 400);
    }

    // El resumen va al comienzo y no cambia durante la conversación (así aprovecha la caché de DeepSeek)
    const messages = [
      { role: 'system', content: SISTEMA },
      ...historial.map((m, i) => ({
        role: m.role,
        content: i === 0 ? '<datos_de_la_tienda>\n' + datos + '\n</datos_de_la_tienda>\n\n' + m.content : m.content,
      })),
    ];
    const r = await fetch(env('DEEPSEEK_URL') || DEEPSEEK, { // DEEPSEEK_URL solo para pruebas
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env('DEEPSEEK_API_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: env('DEEPSEEK_MODEL') || 'deepseek-v4-pro', messages, stream: true, max_tokens: 16000 }),
    });
    if (!r.ok || !r.body) {
      const txt = await r.text().catch(() => '');
      console.error('DeepSeek', r.status, txt.slice(0, 500));
      return json({ error: mensajeError(r.status, txt) }, 502);
    }

    const enc = new TextEncoder();
    const lector = r.body.pipeThrough(new TextDecoderStream()).getReader();
    const salida = new ReadableStream({
      async start(ctl) {
        let resto = '', fin = '';
        try {
          for (;;) {
            const { done, value } = await lector.read();
            if (done) break;
            resto += value;
            const lineas = resto.split('\n');
            resto = lineas.pop() || '';
            for (const l of lineas) {
              const t = l.trim();
              if (!t.startsWith('data:')) continue; // comentarios ": keep-alive" y líneas vacías
              const d = t.slice(5).trim();
              if (d === '[DONE]') continue;
              let ev: { choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }> };
              try { ev = JSON.parse(d); } catch { continue; }
              const c = ev.choices?.[0];
              if (c?.delta?.content) ctl.enqueue(enc.encode(c.delta.content)); // el razonamiento (reasoning_content) no se muestra
              if (c?.finish_reason) fin = c.finish_reason;
            }
          }
          if (fin === 'length') ctl.enqueue(enc.encode('\n\n_(La respuesta se cortó por ser muy larga. Pide que continúe o pregunta algo más específico.)_'));
          else if (fin === 'content_filter') ctl.enqueue(enc.encode('\n\n[[ERROR]] DeepSeek no pudo responder esta pregunta. Prueba a formularla de otra manera.'));
          else if (!fin) ctl.enqueue(enc.encode('\n\n[[ERROR]] Se cortó la conexión con DeepSeek. Intenta de nuevo.'));
        } catch (e) {
          console.error(e);
          ctl.enqueue(enc.encode('\n\n[[ERROR]] Se cortó la conexión con DeepSeek. Intenta de nuevo.'));
        } finally {
          ctl.close();
        }
      },
      cancel() { lector.cancel().catch(() => {}); },
    });
    return new Response(salida, { headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error(e);
    return json({ error: 'No se pudo completar el análisis. Intenta de nuevo.' }, 502);
  }
});

function mensajeError(status: number, txt: string): string {
  if (status === 401) return 'La clave de DeepSeek no es válida. Revisa DEEPSEEK_API_KEY.';
  if (status === 402) return 'La cuenta de DeepSeek no tiene saldo. Recarga en platform.deepseek.com.';
  if (status === 429) return 'DeepSeek está recibiendo muchas consultas. Espera un minuto e intenta de nuevo.';
  if (status === 400 || status === 422) return 'DeepSeek rechazó la consulta: ' + txt.slice(0, 200);
  if (status >= 500) return `DeepSeek no está disponible en este momento (${status}). Intenta de nuevo en unos minutos.`;
  return `Error de DeepSeek (${status}). Intenta de nuevo.`;
}

// Pregunta mínima, sin razonamiento, para comprobar la clave, el saldo y el modelo
async function probar() {
  const modelo = env('DEEPSEEK_MODEL') || 'deepseek-v4-pro';
  if (!env('DEEPSEEK_API_KEY')) return json({ ok: false, modelo, error: 'Falta DEEPSEEK_API_KEY en Supabase' });
  const r = await fetch(env('DEEPSEEK_URL') || DEEPSEEK, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('DEEPSEEK_API_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelo, thinking: { type: 'disabled' }, max_tokens: 20,
      messages: [{ role: 'user', content: 'Responde solo con la palabra: listo' }] }),
  });
  const txt = await r.text().catch(() => '');
  if (!r.ok) return json({ ok: false, modelo, error: mensajeError(r.status, txt) });
  let respuesta = '';
  try { respuesta = String(JSON.parse(txt).choices?.[0]?.message?.content || '').slice(0, 40); } catch { /* sin texto */ }
  return json({ ok: true, modelo, respuesta });
}

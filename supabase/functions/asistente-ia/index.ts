// Función del servidor "asistente-ia": el asistente de análisis de la tienda dentro del sistema.
//
// El sistema (solo el dueño) le manda un resumen de ventas y stock por sucursal, modelo, talla y color,
// y la conversación. Esta función comprueba que quien pregunta sea administrador, le pasa todo a
// Claude y devuelve la respuesta en texto a medida que se escribe.
//
// Variables (Supabase > Edge Functions > Secrets): ANTHROPIC_API_KEY.
// SUPABASE_URL y SUPABASE_ANON_KEY las pone Supabase.
import Anthropic from 'npm:@anthropic-ai/sdk@1.23.0';

const env = (k: string) => (Deno.env.get(k) || '').trim();
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const MAX_DATOS = 600_000; // caracteres del resumen de la tienda
const MAX_MENSAJES = 30;

const SISTEMA = `Eres el analista comercial de Dunno Clothing, una tienda de ropa urbana (streetwear) en Bolivia con tres sucursales: Tarija, Cochabamba y Santa Cruz, más una tienda online. Hablas con el dueño, en español de Bolivia, claro y directo, sin tecnicismos. Los montos están en bolivianos (Bs).

Recibirás un resumen de los datos reales del sistema: ventas por modelo, talla, color y sucursal en distintos períodos, el stock actual de cada sucursal y algunos totales. Úsalo así:
- Basa cada conclusión en los números del resumen y cítalos (unidades, Bs, días de stock). No inventes datos que no estén ahí; si algo no se puede saber con lo que hay, dilo en una línea.
- "Se vende rápido" significa alta venta reciente frente a lo que queda: mira las unidades de los últimos 7 y 30 días, la venta por día y los días de stock que quedan (stock / venta diaria). Una talla agotada que se venía vendiendo es prioridad de reposición.
- Para reponer, recomienda cantidades concretas por modelo, color, talla y sucursal, pensando en cubrir unas 4 semanas de venta, y ordena por urgencia. Si una sucursal tiene sobrestock de algo que otra vende rápido, sugiere moverlo entre sucursales antes de comprar más.
- Señala también lo que no se mueve (stock alto sin ventas en 30 a 90 días) y qué hacer con eso (promoción, traslado, liquidación).
- Las ventas del historial antiguo no traen talla ni color: solo cuentan para el total por modelo.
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
    if (!(await esAdmin(req))) return json({ error: 'Solo el dueño puede usar el asistente. Vuelve a iniciar sesión.' }, 401);
    if (!env('ANTHROPIC_API_KEY')) return json({ error: 'Falta configurar la clave de Claude (ANTHROPIC_API_KEY).' }, 500);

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

    // El resumen va como primer bloque de la conversación y se guarda en caché: las preguntas
    // siguientes no vuelven a pagar todo el resumen.
    const messages: Anthropic.Beta.BetaMessageParam[] = historial.map((m, i) =>
      i === 0
        ? {
          role: 'user',
          content: [
            { type: 'text', text: '<datos_de_la_tienda>\n' + datos + '\n</datos_de_la_tienda>', cache_control: { type: 'ephemeral' } },
            { type: 'text', text: m.content },
          ],
        }
        : { role: m.role, content: m.content }
    );

    const client = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
    const stream = client.beta.messages.stream({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      // si el modelo se negara a responder, el servidor de Claude reintenta con el modelo de respaldo recomendado
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SISTEMA,
      messages,
    });

    const enc = new TextEncoder();
    const salida = new ReadableStream({
      async start(ctl) {
        try {
          for await (const ev of stream) {
            if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') ctl.enqueue(enc.encode(ev.delta.text));
          }
          const final = await stream.finalMessage();
          if (final.stop_reason === 'refusal') ctl.enqueue(enc.encode('\n\n[[ERROR]] Claude no pudo responder esta pregunta. Prueba a formularla de otra manera.'));
          else if (final.stop_reason === 'max_tokens') ctl.enqueue(enc.encode('\n\n_(La respuesta se cortó por ser muy larga. Pide que continúe o pregunta algo más específico.)_'));
        } catch (e) {
          console.error(e);
          ctl.enqueue(enc.encode('\n\n[[ERROR]] ' + mensajeError(e)));
        } finally {
          ctl.close();
        }
      },
      cancel() { stream.abort(); },
    });
    return new Response(salida, { headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error(e);
    return json({ error: mensajeError(e) }, 502);
  }
});

function mensajeError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'La clave de Claude no es válida. Revisa ANTHROPIC_API_KEY.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'La cuenta de Claude no tiene permiso para este modelo.';
  if (e instanceof Anthropic.RateLimitError) return 'Claude está recibiendo muchas consultas. Espera un minuto e intenta de nuevo.';
  if (e instanceof Anthropic.BadRequestError) {
    const m = String((e as Error).message || '');
    if (/credit|billing|balance/i.test(m)) return 'La cuenta de Claude no tiene saldo. Carga créditos en platform.claude.com.';
    return 'Claude rechazó la consulta: ' + m.slice(0, 200);
  }
  if (e instanceof Anthropic.APIError) return `Error de Claude (${e.status ?? 'sin código'}). Intenta de nuevo en un momento.`;
  return 'No se pudo completar el análisis. Intenta de nuevo.';
}

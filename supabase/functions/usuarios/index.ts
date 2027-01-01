// Función del servidor "usuarios": el dueño crea y controla las cuentas de las sucursales desde la pestaña Equipo.
//
// Solo un administrador activo puede usarla (se comprueba con su sesión). Acciones:
//   crear  { usuario, nombre, sucursal, clave }  → cuenta de vendedor de esa sucursal
//   clave  { id, clave }                          → nueva contraseña para un vendedor
//   activo { id, activo }                         → desactivar (no puede ni iniciar sesión) o reactivar
// Los vendedores entran con su usuario (sin @); por dentro el correo es usuario@USUARIOS_DOMINIO.
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY las pone Supabase.

const env = (k: string) => (Deno.env.get(k) || '').trim();
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const DOMINIO = 'usuarios.dunnoclothing.com';
const SUCURSALES = ['tarija', 'cochabamba', 'santacruz'];
const base = () => env('SUPABASE_URL').replace(/\/+$/, '');
const srv = () => ({ apikey: env('SUPABASE_SERVICE_ROLE_KEY'), Authorization: `Bearer ${env('SUPABASE_SERVICE_ROLE_KEY')}`, 'Content-Type': 'application/json' });

async function esAdmin(req: Request): Promise<boolean> {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const r = await fetch(`${base()}/rest/v1/rpc/es_admin`, {
    method: 'POST',
    headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) return false;
  return (await r.json().catch(() => false)) === true;
}

async function perfil(id: string) {
  const r = await fetch(`${base()}/rest/v1/perfiles?id=eq.${encodeURIComponent(id)}&select=id,rol`, { headers: srv() });
  const a = await r.json().catch(() => []);
  return Array.isArray(a) ? a[0] : null;
}

async function actualizarPerfil(id: string, patch: Record<string, unknown>) {
  const r = await fetch(`${base()}/rest/v1/perfiles?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: { ...srv(), Prefer: 'return=minimal' }, body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error('No se pudo guardar el perfil');
}

async function authAdmin(ruta: string, metodo: string, cuerpo: unknown) {
  const r = await fetch(`${base()}/auth/v1/admin/users${ruta}`, { method: metodo, headers: srv(), body: JSON.stringify(cuerpo) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

const claveValida = (c: unknown) => typeof c === 'string' && c.length >= 8 && c.length <= 72;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);
  try {
    if (!(await esAdmin(req))) return json({ error: 'Solo el dueño puede administrar usuarios' }, 403);
    const b = await req.json().catch(() => ({}));

    if (b.accion === 'crear') {
      const usuario = String(b.usuario || '').trim().toLowerCase();
      const nombre = String(b.nombre || '').trim().slice(0, 60);
      if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(usuario)) return json({ error: 'El usuario debe tener de 3 a 30 letras o números, sin espacios ni tildes' }, 400);
      if (!SUCURSALES.includes(b.sucursal)) return json({ error: 'Elige la sucursal' }, 400);
      if (!claveValida(b.clave)) return json({ error: 'La contraseña debe tener al menos 8 caracteres' }, 400);
      const { ok, d } = await authAdmin('', 'POST', {
        email: `${usuario}@${DOMINIO}`, password: b.clave, email_confirm: true, user_metadata: { nombre: nombre || usuario },
      });
      if (!ok) {
        const msg = String(d.msg || d.message || d.error_description || '');
        return json({ error: /already|registered|exists/i.test(msg) ? 'Ese usuario ya existe' : 'No se pudo crear el usuario' }, 400);
      }
      await actualizarPerfil(d.id, { rol: 'vendedor', sucursal: b.sucursal, nombre: nombre || usuario, activo: true });
      return json({ ok: true, id: d.id });
    }

    if (b.accion === 'clave' || b.accion === 'activo') {
      const p = b.id ? await perfil(String(b.id)) : null;
      if (!p) return json({ error: 'Usuario no encontrado' }, 404);
      if (p.rol === 'admin') return json({ error: 'Las cuentas de dueño se administran desde Supabase' }, 400);
      if (b.accion === 'clave') {
        if (!claveValida(b.clave)) return json({ error: 'La contraseña debe tener al menos 8 caracteres' }, 400);
        const { ok } = await authAdmin(`/${p.id}`, 'PUT', { password: b.clave });
        return ok ? json({ ok: true }) : json({ error: 'No se pudo cambiar la contraseña' }, 400);
      }
      const activo = b.activo === true;
      // Desactivado = bloqueado para iniciar sesión (y la base de datos ya no le deja leer ni vender)
      const { ok } = await authAdmin(`/${p.id}`, 'PUT', { ban_duration: activo ? 'none' : '876000h' });
      if (!ok) return json({ error: 'No se pudo cambiar el estado' }, 400);
      await actualizarPerfil(p.id, { activo });
      return json({ ok: true });
    }

    return json({ error: 'Acción desconocida' }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Error' }, 500);
  }
});

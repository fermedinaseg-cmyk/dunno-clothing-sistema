-- =============================================================================
-- Dunno Clothing · Pago con QR automático (Banco Económico, API Market)
-- Ejecutar en Supabase > SQL Editor DESPUÉS de schema.sql y tienda.sql
-- (usa public._pedido_estado, que está en tienda.sql).
-- Es seguro ejecutarlo más de una vez.
--
-- La función del servidor "pago-qr" (supabase/functions/pago-qr) es la única que
-- habla con el banco. Estas funciones solo las puede usar esa función (rol
-- service_role): el navegador no puede marcar pedidos como pagados.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Datos de un pedido para cobrarlo con QR (código + celular del cliente)
-- -----------------------------------------------------------------------------
create or replace function public.pago_qr_datos(p_codigo text, p_telefono text)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
           'id', o.id,
           'codigo', o.data ->> 'codigo',
           'estado', o.data ->> 'estado',
           'sucursal', o.data ->> 'sucursal',
           'total', o.data -> 'total',
           'metodo', o.data -> 'pago' ->> 'metodo',
           'qr', o.data -> 'pago' -> 'qr',
           'vence', (o.data ->> 'ts')::bigint
                    + coalesce((public._ajustes() ->> 'hold_horas')::numeric, 12) * 3600000)
    from public.docs o
   where o.coleccion = 'orders'
     and upper(o.data ->> 'codigo') = upper(btrim(p_codigo))
     and public._tel(o.data -> 'cliente' ->> 'telefono') = public._tel(p_telefono)
   limit 1;
$$;

-- Guarda el QR generado por el banco. Si el pedido ya tenía uno, no lo pisa y
-- devuelve el que ya estaba (para no tener dos QR cobrables del mismo pedido).
create or replace function public.pago_qr_guardar(p_codigo text, p_qr jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  o public.docs%rowtype;
begin
  select * into o from public.docs
   where coleccion = 'orders' and upper(data ->> 'codigo') = upper(btrim(p_codigo)) for update;
  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  if o.data -> 'pago' -> 'qr' is not null and not coalesce((o.data -> 'pago' -> 'qr' ->> 'anulado')::boolean, false) then
    return o.data -> 'pago' -> 'qr';
  end if;
  if o.data ->> 'estado' <> 'pendiente' then
    raise exception 'El pedido ya no está pendiente de pago';
  end if;
  update public.docs set data = jsonb_set(data, '{pago,qr}', p_qr)
   where coleccion = 'orders' and id = o.id;
  return p_qr;
end;
$$;

-- Confirma el pago de un QR. Solo marca el pedido como pagado si el QR es el
-- de ese pedido, la moneda es BOB y el monto es exactamente el total.
-- Devuelve: 'pagado' | 'ya_estaba:<estado>' | 'monto_distinto' | 'no_encontrado'
create or replace function public.pago_qr_confirmar(p_qr_id text, p_pago jsonb)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  o       public.docs%rowtype;
  v_monto numeric := (p_pago ->> 'amount')::numeric;
begin
  select * into o from public.docs
   where coleccion = 'orders' and data -> 'pago' -> 'qr' ->> 'id' = p_qr_id for update;
  if not found then
    return 'no_encontrado';
  end if;
  -- guarda siempre lo que informó el banco (sirve para conciliar)
  update public.docs set data = jsonb_set(data, '{pago,banco}', p_pago)
   where coleccion = 'orders' and id = o.id;
  if o.data ->> 'estado' not in ('pendiente', 'cancelado') then
    return 'ya_estaba:' || (o.data ->> 'estado');
  end if;
  if coalesce(p_pago ->> 'currency', 'BOB') <> 'BOB' or v_monto is null
     or round(v_monto, 2) <> round((o.data ->> 'total')::numeric, 2) then
    update public.docs set data = jsonb_set(data, '{pago,alerta}',
             to_jsonb('El banco informó un pago de ' || coalesce(p_pago ->> 'currency', '') || ' '
                      || coalesce(p_pago ->> 'amount', '?') || ' y el pedido es de Bs ' || (o.data ->> 'total')))
     where coleccion = 'orders' and id = o.id;
    return 'monto_distinto';
  end if;
  -- Pago de un pedido que se canceló (por ejemplo, el cliente hizo otro pedido y después pagó el QR
  -- anterior): se reactiva si todavía hay stock; si no, queda una alerta para devolver o coordinar.
  if o.data ->> 'estado' = 'cancelado' then
    begin
      perform public._pedido_estado(o.id, 'pagado', 'banco');
    exception when others then
      update public.docs set data = jsonb_set(data, '{pago,alerta}',
               to_jsonb('Llegó el pago de Bs ' || (p_pago ->> 'amount') || ' de este pedido cancelado y ya no hay stock: devuelve el dinero o coordina con el cliente'))
       where coleccion = 'orders' and id = o.id;
      return 'pago_en_cancelado';
    end;
    update public.docs set data = jsonb_set(data #- '{pago,alerta}', '{pago,auto}', 'true')
     where coleccion = 'orders' and id = o.id;
    return 'pagado';
  end if;
  update public.docs set data = jsonb_set(data #- '{pago,alerta}', '{pago,auto}', 'true')
   where coleccion = 'orders' and id = o.id;
  perform public._pedido_estado(o.id, 'pagado', 'banco');
  return 'pagado';
end;
$$;

-- Pedidos con QR de los últimos 3 días, para revisar pagos y anular QR vencidos
create or replace function public.pago_qr_lista()
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'codigo', o.data ->> 'codigo',
           'estado', o.data ->> 'estado',
           'qr_id', o.data -> 'pago' -> 'qr' ->> 'id',
           'anulado', coalesce((o.data -> 'pago' -> 'qr' ->> 'anulado')::boolean, false),
           'vence', (o.data ->> 'ts')::bigint
                    + coalesce((public._ajustes() ->> 'hold_horas')::numeric, 12) * 3600000)), '[]'::jsonb)
    from public.docs o
   where o.coleccion = 'orders'
     and o.data -> 'pago' -> 'qr' ->> 'id' is not null
     and (o.data ->> 'ts')::bigint > (extract(epoch from now()) * 1000)::bigint - 3 * 86400000;
$$;

-- Marca como anulado el QR de un pedido (después de anularlo en el banco)
create or replace function public.pago_qr_anulado(p_qr_id text)
returns void
language sql security definer
set search_path = public
as $$
  update public.docs set data = jsonb_set(data, '{pago,qr,anulado}', 'true')
   where coleccion = 'orders' and data -> 'pago' -> 'qr' ->> 'id' = p_qr_id;
$$;

do $$
declare f text;
begin
  foreach f in array array['public.pago_qr_datos(text, text)', 'public.pago_qr_guardar(text, jsonb)',
                           'public.pago_qr_confirmar(text, jsonb)', 'public.pago_qr_lista()',
                           'public.pago_qr_anulado(text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

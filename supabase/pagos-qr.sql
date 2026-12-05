-- =============================================================================
-- Dunno Clothing · Pago con QR automático (Banco Económico, API Market)
-- Ejecutar en Supabase > SQL Editor DESPUÉS de schema.sql y tienda.sql.
-- Es seguro ejecutarlo más de una vez.
--
-- La función del servidor "pago-qr" (supabase/functions/pago-qr) es la única que
-- habla con el banco. Estas funciones solo las puede usar esa función (rol
-- service_role): el navegador no puede marcar pedidos como pagados.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Cambio de estado de un pedido (lo usan el dueño y el pago automático)
-- -----------------------------------------------------------------------------
create or replace function public._pedido_estado(p_id text, p_estado text, p_por text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  o        public.docs%rowtype;
  v_now    bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_met    text;
  v_pago   jsonb;
  v_venta  text;
begin
  if p_estado not in ('pendiente', 'pagado', 'preparando', 'enviado', 'entregado', 'cancelado') then
    raise exception 'Estado inválido';
  end if;
  select * into o from public.docs where coleccion = 'orders' and id = p_id for update;
  if not found then
    raise exception 'Pedido no encontrado';
  end if;
  if o.data ->> 'estado' = p_estado then
    return o.data;
  end if;

  v_venta := 'o-' || (o.data ->> 'codigo');
  v_met := o.data -> 'pago' ->> 'metodo';

  if p_estado = 'cancelado' then
    update public.docs set data = jsonb_set(data, '{anulada}', 'true')
     where coleccion = 'sales' and id = v_venta;
  elsif p_estado in ('pagado', 'preparando', 'enviado', 'entregado') then
    -- Si estaba cancelado y se reactiva, verifica que aún haya stock
    if o.data ->> 'estado' = 'cancelado' then
      if exists (
        select 1
          from jsonb_to_recordset(o.data -> 'items') as i(p text, t text, c text, q int)
          left join public._stock(o.data ->> 'sucursal') s on s.p = i.p and s.t = i.t and s.c = i.c
         where coalesce(s.q, 0) < i.q
      ) then
        raise exception 'Ya no hay stock para reactivar este pedido';
      end if;
    end if;
    v_pago := case when v_met in ('contraentrega', 'tienda')
                   then jsonb_build_object('ef', o.data -> 'total', 'qr', 0, 'tj', 0, 'gc', 0)
                   else jsonb_build_object('ef', 0, 'qr', o.data -> 'total', 'tj', 0, 'gc', 0) end;
    insert into public.docs (coleccion, id, data)
    values ('sales', v_venta, jsonb_build_object(
      'ts', v_now,
      'sucursal', o.data ->> 'sucursal',
      'items', o.data -> 'items',
      'bruto', o.data -> 'subtotal',
      'desc', o.data -> 'descuento',
      'total', ((o.data ->> 'total')::numeric - coalesce((o.data ->> 'envio')::numeric, 0)),
      'envio', o.data -> 'envio',
      'pago', v_pago,
      'online', true,
      'pedido', o.data ->> 'codigo',
      'by', null))
    on conflict (coleccion, id) do update
       set data = jsonb_set(public.docs.data, '{anulada}', 'false');
  end if;

  update public.docs
     set data = jsonb_set(jsonb_set(data, '{estado}', to_jsonb(p_estado)), '{historial}',
                (data -> 'historial') || jsonb_build_array(
                  jsonb_build_object('ts', v_now, 'estado', p_estado, 'por', p_por)))
   where coleccion = 'orders' and id = p_id
  returning data into o.data;

  return o.data;
end;
$$;
revoke all on function public._pedido_estado(text, text, text) from public, anon, authenticated;

-- El dueño sigue cambiando estados igual que antes
create or replace function public.pedido_cambiar_estado(p_id text, p_estado text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.es_admin() then
    raise exception 'Solo el dueño puede cambiar el estado';
  end if;
  return public._pedido_estado(p_id, p_estado, auth.uid()::text);
end;
$$;
revoke all on function public.pedido_cambiar_estado(text, text) from public, anon;
grant execute on function public.pedido_cambiar_estado(text, text) to authenticated;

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
  if o.data ->> 'estado' <> 'pendiente' then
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

-- -----------------------------------------------------------------------------
-- Seguimiento del pedido: ahora también devuelve el QR automático (si hay uno)
-- -----------------------------------------------------------------------------
create or replace function public.consultar_pedido(p_codigo text, p_telefono text)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
           'codigo', o.data ->> 'codigo',
           'ts', o.data -> 'ts',
           'estado', o.data ->> 'estado',
           'sucursal', o.data ->> 'sucursal',
           'items', o.data -> 'items',
           'subtotal', o.data -> 'subtotal',
           'descuento', o.data -> 'descuento',
           'envio', o.data -> 'envio',
           'total', o.data -> 'total',
           'entrega', o.data -> 'entrega',
           'pago', jsonb_build_object('metodo', o.data -> 'pago' ->> 'metodo',
                                      'comprobante', (o.data -> 'pago' ->> 'comprobante') is not null,
                                      'auto', coalesce((o.data -> 'pago' ->> 'auto')::boolean, false),
                                      'qr', case when o.data ->> 'estado' = 'pendiente'
                                                  and not coalesce((o.data -> 'pago' -> 'qr' ->> 'anulado')::boolean, false)
                                                 then o.data -> 'pago' -> 'qr' -> 'img' end),
           'historial', o.data -> 'historial',
           'vence', (o.data ->> 'ts')::bigint
                    + coalesce((public._ajustes() ->> 'hold_horas')::numeric, 12) * 3600000
         )
    from public.docs o
   where o.coleccion = 'orders'
     and upper(o.data ->> 'codigo') = upper(btrim(p_codigo))
     and public._tel(o.data -> 'cliente' ->> 'telefono') = public._tel(p_telefono)
   limit 1;
$$;
revoke all on function public.consultar_pedido(text, text) from public;
grant execute on function public.consultar_pedido(text, text) to anon, authenticated;

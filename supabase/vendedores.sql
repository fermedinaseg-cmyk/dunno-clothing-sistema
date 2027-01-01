-- ============================================================================
-- Dunno Clothing · Control de vendedores
-- Descuento máximo para vendedores (el dueño lo cambia en la pestaña Equipo).
--
-- Cómo usarlo: Supabase > SQL Editor > New query > pegar TODO este archivo > Run.
-- Es seguro ejecutarlo más de una vez. (Ya está incluido en schema.sql para instalaciones nuevas.)
-- ============================================================================

-- Descuento máximo (%) que puede dar un vendedor. Se guarda en docs settings/vendedores.
create or replace function public.limite_descuento()
returns numeric
language sql stable security definer
set search_path = public
as $$
  select coalesce((select (d.data ->> 'desc_max_pct')::numeric
                     from public.docs d
                    where d.coleccion = 'settings' and d.id = 'vendedores'), 15);
$$;
revoke all on function public.limite_descuento() from public, anon;
grant execute on function public.limite_descuento() to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Registrar una venta (valida stock, precio y sucursal; evita vender de más)
--    p_items: [{"p":"id-producto","t":"M","c":"Negro","q":1}, ...]
--    p_pago : {"ef":0,"qr":0,"tj":0,"gc":0}  (debe sumar el total)
-- ---------------------------------------------------------------------------
create or replace function public.registrar_venta(
  p_sucursal text,
  p_items    jsonb,
  p_desc     numeric,
  p_pago     jsonb
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_items  jsonb := '[]'::jsonb;
  v_bruto  numeric := 0;
  v_total  numeric;
  v_desc   numeric := coalesce(p_desc, 0);
  v_pagado numeric;
  v_id     text;
  r        record;
  v_disp   integer;
  v_precio numeric;
  v_max    numeric;
begin
  if v_uid is null then
    raise exception 'No autenticado';
  end if;
  if p_sucursal not in ('tarija', 'cochabamba', 'santacruz') then
    raise exception 'Sucursal inválida';
  end if;
  if not public.es_admin() then
    if public.mi_sucursal() is distinct from p_sucursal then
      raise exception 'No puedes vender en esa sucursal';
    end if;
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La venta no tiene prendas';
  end if;
  if v_desc < 0 then
    raise exception 'Descuento inválido';
  end if;

  -- Una venta a la vez por sucursal: evita vender dos veces la última unidad
  perform pg_advisory_xact_lock(hashtext('venta:' || p_sucursal));

  for r in
    select x.p, upper(trim(x.t)) as t, x.c, sum(x.q)::int as q
      from jsonb_to_recordset(p_items) as x(p text, t text, c text, q int)
     group by x.p, upper(trim(x.t)), x.c
  loop
    if r.q is null or r.q <= 0 then
      raise exception 'Cantidad inválida';
    end if;
    select (data ->> 'precio')::numeric into v_precio
      from public.docs
     where coleccion = 'products' and id = r.p
       and coalesce((data ->> 'activo')::boolean, true);
    if v_precio is null then
      raise exception 'Producto no disponible: %', r.p;
    end if;
    select coalesce(sum(s.q), 0) into v_disp
      from public._stock(p_sucursal) s
     where s.p = r.p and s.t = r.t and s.c = r.c;
    if v_disp < r.q then
      raise exception 'Sin stock suficiente de % % % (quedan %)', r.p, r.t, r.c, v_disp;
    end if;
    v_bruto := v_bruto + v_precio * r.q;
    v_items := v_items || jsonb_build_array(
      jsonb_build_object('p', r.p, 't', r.t, 'c', r.c, 'q', r.q, 'pr', v_precio));
  end loop;

  if v_desc > v_bruto then
    raise exception 'El descuento no puede superar el subtotal';
  end if;
  -- Los vendedores tienen un descuento máximo (el dueño lo cambia en la pestaña Equipo)
  if not public.es_admin() then
    v_max := public.limite_descuento();
    if v_desc > round(v_bruto * v_max / 100, 2) then
      raise exception 'El descuento máximo para vendedores es % %% (Bs % en esta venta)', v_max, round(v_bruto * v_max / 100, 2);
    end if;
  end if;
  v_total := v_bruto - v_desc;

  v_pagado := coalesce((p_pago ->> 'ef')::numeric, 0) + coalesce((p_pago ->> 'qr')::numeric, 0)
            + coalesce((p_pago ->> 'tj')::numeric, 0) + coalesce((p_pago ->> 'gc')::numeric, 0);
  if abs(v_pagado - v_total) > 0.5 then
    raise exception 'El pago (%) no coincide con el total (%)', v_pagado, v_total;
  end if;

  v_id := gen_random_uuid()::text;
  insert into public.docs (coleccion, id, data)
  values ('sales', v_id, jsonb_build_object(
    'ts', (extract(epoch from clock_timestamp()) * 1000)::bigint,
    'sucursal', p_sucursal,
    'items', v_items,
    'bruto', v_bruto,
    'desc', v_desc,
    'total', v_total,
    'pago', jsonb_build_object(
      'ef', coalesce((p_pago ->> 'ef')::numeric, 0), 'qr', coalesce((p_pago ->> 'qr')::numeric, 0),
      'tj', coalesce((p_pago ->> 'tj')::numeric, 0), 'gc', coalesce((p_pago ->> 'gc')::numeric, 0)),
    'by', v_uid::text
  ));

  return jsonb_build_object('id', v_id, 'total', v_total, 'bruto', v_bruto);
end;
$$;

revoke all on function public.registrar_venta(text, jsonb, numeric, jsonb) from public, anon;
grant execute on function public.registrar_venta(text, jsonb, numeric, jsonb) to authenticated;

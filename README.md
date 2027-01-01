# Dunno Clothing · Sistema de ventas e inventario

Sistema web para las 3 sucursales (Tarija, Cochabamba y Santa Cruz):

- **Ventas** por sucursal, con pago en efectivo, QR, tarjeta, giftcard o mixto, y descuentos.
- **Inventario** por modelo, marca, talla y color en cada sucursal. Ingresos, transferencias y ajustes.
- **Drops** (lanzamientos) y **fotos** de cada prenda.
- **Dashboard** del dueño: ventas, sucursales, modelos, tallas, colores, pagos, descuentos y alertas de stock.
- **Catálogo para clientes** con enlace público y botón de WhatsApp, siempre al día con el stock.
- **Catálogo PDF** e imágenes listas para enviar.
- **Tienda online** para tus clientes (la página principal): catálogo con filtros, página de cada prenda, carrito, compra sin cuenta, pago con QR o transferencia, delivery o retiro, códigos de descuento y seguimiento del pedido. Usa **el mismo inventario** del sistema: lo que se vende en tienda o en línea se descuenta de un solo stock.
- **Cuentas separadas**: el dueño ve todo; cada vendedor solo vende y ve lo de su sucursal.

Ya trae cargados tus datos: 226 modelos, el inventario del 12 de octubre de 2026 (2.234 prendas), el historial de ventas de junio a septiembre y las 399 fotos.

## Cómo se publica

```
Tu navegador ──► GitHub Pages (la página)  ──►  Supabase (base de datos, usuarios y fotos)
```

| Pieza | Para qué sirve | Costo |
|---|---|---|
| **Supabase** | Base de datos, inicio de sesión y fotos | Gratis para empezar |
| **GitHub Pages** | Muestra la página en internet | Gratis (repositorio público) |

Si tu repositorio es **privado** y no pagas GitHub Pro, GitHub Pages no funciona. En ese caso usa **Netlify**, **Vercel** o **Cloudflare Pages** (gratis): conecta el repositorio y como carpeta a publicar elige `web`, sin comando de compilación.

## Puesta en marcha (unos 30 minutos)

### 1. Crear la base de datos en Supabase
1. Entra a [supabase.com](https://supabase.com), crea una cuenta y toca **New project**.
2. Ponle nombre (por ejemplo `dunno`), escribe una contraseña para la base de datos (guárdala) y elige la región **South America (São Paulo)**.
3. Espera 1 o 2 minutos a que termine de crearse.

### 2. Crear las tablas
1. En Supabase abre **SQL Editor → New query**.
2. Abre el archivo [`supabase/schema.sql`](supabase/schema.sql) de este repositorio, copia **todo** su contenido, pégalo y toca **Run**.
3. Debe decir *Success*. Puedes ejecutarlo más de una vez sin problema.
4. Repite lo mismo con el archivo [`supabase/tienda.sql`](supabase/tienda.sql) (pedidos, códigos de descuento y comprobantes de la tienda online). **Siempre en este orden: primero `schema.sql`, después `tienda.sql`.**

### 3. Crear tu cuenta de dueño
1. En Supabase abre **Authentication → Users → Add user → Create new user**.
2. Escribe **tu correo** y una contraseña, y marca **Auto Confirm User**.
3. La **primera cuenta que se crea queda como dueño**. Las siguientes serán vendedores.

### 4. Conectar la página con Supabase
1. En Supabase abre **Project Settings → API**.
2. Copia el **Project URL** y la clave **anon public**.
3. En GitHub abre el archivo [`web/config.js`](web/config.js), toca el lápiz (editar) y reemplaza:
   - `https://TU-PROYECTO.supabase.co` por tu Project URL
   - `PEGA-AQUI-TU-CLAVE-ANON` por la clave anon
   - (opcional) los números de WhatsApp de cada sucursal, con código de país y sin signos. Ejemplo: `59171234567`
4. Guarda los cambios (**Commit changes**).

> La clave **anon** es pública por diseño, la protección está en las reglas de la base de datos. **Nunca** pegues aquí la clave `service_role`.

### 5. Cargar tus datos (modelos, inventario, historial y fotos)
1. En GitHub abre **Settings → Secrets and variables → Actions → New repository secret** y crea dos secretos:
   - `SUPABASE_URL` → el mismo Project URL
   - `SUPABASE_SERVICE_ROLE_KEY` → la clave **service_role** (en Supabase: Project Settings → API). Esta clave da acceso total, por eso va solo aquí, como secreto.
2. Abre la pestaña **Actions → Cargar datos iniciales → Run workflow → Run workflow**.
3. Tarda unos 3 minutos. Al terminar en verde, tus datos y fotos ya están en Supabase.

### 6. Publicar la página
1. En GitHub abre **Settings → Pages** y en **Source** elige **GitHub Actions**.
2. Lleva estos archivos a la rama `main` (por ejemplo, aprobando el Pull Request de esta rama).
3. En **Actions → Publicar sitio** verás el avance. Al terminar, tu página queda en:

```
https://fermedinaseg-cmyk.github.io/dunno-clothing-sistema/            ← la tienda online (clientes)
https://fermedinaseg-cmyk.github.io/dunno-clothing-sistema/sistema/    ← el sistema (con inicio de sesión)
https://fermedinaseg-cmyk.github.io/dunno-clothing-sistema/catalogo.html?s=tarija   ← catálogo para clientes
```

Cambia `tarija` por `cochabamba` o `santacruz` para el catálogo de cada sucursal. También lo copias desde el sistema, en **Catálogo → Copiar enlace para clientes**.

### 7. Avisar a Supabase cuál es tu página
En Supabase abre **Authentication → URL Configuration** y en **Site URL** pega la dirección de tu página. Así funcionan los correos de "Olvidé mi contraseña".

## Tienda online

Después de publicar, tu tienda queda en:

```
https://fermedinaseg-cmyk.github.io/dunno-clothing-sistema/
```

**Primeros ajustes (5 minutos).** Entra al sistema con tu cuenta de dueño, abre la pestaña **Tienda online** y completa:
- Los **WhatsApp** y las **direcciones** de cada sucursal.
- Cuánto cobras por **delivery** en cada ciudad (y desde qué monto es gratis).
- Tus **datos bancarios** y la foto de tu **código QR** del banco: se muestran al cliente cuando paga.
- Las **formas de pago** que quieres aceptar y el texto de **cambios**.

**Cómo compra un cliente**
1. Elige su ciudad (cada sucursal vende su propio stock), mira las prendas, escoge color y talla y las agrega al carrito.
2. Pone su nombre y celular, elige retiro, delivery o envío a otra ciudad, y cómo paga. No necesita crear cuenta.
3. Recibe un **código de pedido** (por ejemplo `DN-7K3Q2A`). Las prendas quedan **reservadas 12 horas** (lo cambias en Ajustes) mientras paga.
4. Paga con QR o transferencia y **sube la foto del comprobante** (o te lo manda por WhatsApp). Puede seguir su pedido en `/#/seguimiento` con su código y su celular.

**Cómo lo atiendes tú**
1. En **Pedidos** ves los pedidos nuevos (también te sale un aviso y una alerta en el dashboard).
2. Abres el pedido, revisas el comprobante y tocas **Confirmar pago**. Ahí se registra la venta online en tu dashboard.
3. Avanzas el estado: **Preparando → Enviado/Listo → Entregado**, y escribes al cliente por WhatsApp con un toque.
4. Si cancelas un pedido, o si el cliente no paga a tiempo, **las prendas vuelven al stock solas**.

**Cosas útiles**
- En **Productos → Editar** puedes poner un **precio anterior** (aparece tachado como oferta), una **descripción** y marcar la prenda como **destacada** para la portada.
- En **Tienda online → Códigos de descuento** creas códigos (por porcentaje o monto) con compra mínima y fecha de vencimiento.
- Los vendedores no ven los pedidos online: los atiende el dueño.

**Lo que todavía no incluye** (se puede agregar después):
- **Pago con tarjeta.** El QR ya puede confirmarse solo (ver *Pago con QR automático*); para tarjeta hay que contratar una pasarela.
- **Avisos automáticos por correo o WhatsApp.** Hoy el aviso al dueño es dentro del sistema, y al cliente le escribes tú con el botón de WhatsApp.
- **Cálculo automático del envío a otras ciudades.** Se coordina con el cliente.

## Pago con QR automático (Banco Económico)

El cliente paga con un **QR propio de su pedido, por el monto exacto**, desde la app de cualquier banco. Apenas paga, el pedido pasa solo a **Pagado**, la venta queda registrada y el cliente lo ve en su pantalla. No hace falta revisar comprobantes.

Usa la **API Market del Banco Económico** (Pago Simple con QR). Las claves del banco se guardan solo en Supabase: nunca están en la página ni en el repositorio.

### Cómo funciona
1. El cliente confirma su pedido con "Pago con QR" y la tienda le muestra un QR de **un solo uso** y **monto fijo** (el banco rechaza pagos por otro monto).
2. El banco avisa a la tienda cuando entra el pago. Además, mientras el cliente tiene abierta la página, la tienda consulta cada 4 segundos, y cada 10 minutos una tarea revisa los pagos pendientes, por si algún aviso se pierde.
3. Solo se confirma si el QR es de ese pedido y el monto pagado es exactamente el total.
4. Si el pedido vence o se cancela, su QR se anula en el banco.

### Puesta en marcha (una sola vez)
1. **Base de datos:** en Supabase abre **SQL Editor → New query**, pega todo [`supabase/pagos-qr.sql`](supabase/pagos-qr.sql) y toca **Run**.
2. **Token de Supabase:** en Supabase entra a tu cuenta, **Account → Access Tokens → Generate new token**, y guárdalo en GitHub como secreto `SUPABASE_ACCESS_TOKEN` (**Settings → Secrets and variables → Actions → New repository secret**).
3. **Claves del banco** (te las da tu Ejecutivo de Negocios), también como secretos de GitHub:

   | Secreto | Qué es |
   |---|---|
   | `BANECO_URL` | Pruebas: `https://apimktdesa.baneco.com.bo/ApiGateway` · Producción: `https://apimkt.baneco.com.bo/ApiGateway` |
   | `BANECO_USUARIO` | Usuario de la API |
   | `BANECO_CLAVE` | Contraseña de la API (sin cifrar: se cifra sola con la API del banco) |
   | `BANECO_AES_KEY` | Llave de encriptación AES que te da el banco |
   | `BANECO_CUENTA` | Número de cuenta donde se abonan los cobros |
   | `PAGOS_TOKEN` | Una clave larga inventada por ti (32 caracteres o más). Protege el aviso de pagos y la revisión |

4. En GitHub abre **Actions → Publicar pago con QR → Run workflow**. Copia las claves a Supabase y publica la función.
5. En el sistema, pestaña **Tienda online → Formas de pago**, activa **QR automático del Banco Económico** y guarda.
6. **Aviso de pagos del banco:** pídele a tu Ejecutivo de Negocios que configure la notificación de pagos con:
   - URL: `https://TU-PROYECTO.supabase.co/functions/v1/pago-qr/notify`
   - Autorización **Bearer Token**: el mismo valor de `PAGOS_TOKEN`.

En el ambiente de pruebas los QR no se pueden pagar con apps reales: para simular un pago se manda la imagen del QR por correo al personal del banco. Para pasar a producción cambia `BANECO_URL` y las claves por las de producción y vuelve a correr **Publicar pago con QR**.

Si algo falla al generar el QR, la tienda le ofrece al cliente pagar por transferencia y subir su comprobante, como antes.

## Asistente IA (análisis de la tienda)

La pestaña **Asistente IA** del sistema (solo el dueño) le pasa a DeepSeek un resumen de las ventas y el stock reales de las tres sucursales y la tienda online. Responde con un análisis completo, qué reponer (por modelo, talla, color y sucursal), qué no se vende y cómo van las sucursales, y acepta preguntas de seguimiento.

Cómo se activa (una sola vez):

1. Entra a [platform.deepseek.com](https://platform.deepseek.com), crea una cuenta, recarga saldo en **Top up** y crea una clave en **API keys**.
2. En GitHub: **Settings → Secrets and variables → Actions → New repository secret**, con el nombre `DEEPSEEK_API_KEY` y la clave como valor.
3. En **Actions**, ejecuta **Publicar funciones del servidor** (copia la clave a Supabase y publica la función `asistente-ia`).

Usa el modelo `deepseek-v4-pro`. Para usar otro, crea también el secreto `DEEPSEEK_MODEL` (por ejemplo `deepseek-flash`, más barato) y vuelve a ejecutar el paso 3. Cada consulta cuesta centavos de dólar y se cobra a esa cuenta de DeepSeek. El resumen de la tienda solo se envía cuando el dueño hace una pregunta.

## Ventas del sistema de caja (sincronización automática)

Todas las noches (01:23, hora de Bolivia) un robot entra al sistema de caja de las sucursales con tu usuario y trae
las ventas al **historial**: cada venta con su forma de pago exacta y cada prenda con su talla y color. Rehace el mes
actual y el anterior, así también recoge las ventas corregidas o anuladas. El historial **no descuenta stock**: solo
alimenta el historial de ventas, los reportes y el Asistente IA. El stock sigue saliendo del inventario que cargas.

- Secretos necesarios (GitHub → Settings → Secrets and variables → Actions): `VENTAS_USUARIO` y `VENTAS_CLAVE`
  (tu usuario del sistema de caja), además de `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`.
- Para traerlo al momento o rehacer meses anteriores: GitHub → Actions → **Sistema de ventas (caja)** →
  Run workflow. En "desde" pon el mes (por ejemplo `2026-10`); vacío = mes actual y anterior.
- Si cambias la contraseña del sistema de caja, actualiza el secreto `VENTAS_CLAVE`.
- Los registros de GitHub solo muestran qué meses se actualizaron, nunca montos ni datos de ventas.

## Agregar vendedores (usuarios de sucursal)
1. La primera vez, ejecuta `supabase/vendedores.sql` en Supabase → SQL Editor (activa el descuento máximo).
2. En el sistema entra a **Equipo → Crear usuario de sucursal**: elige la sucursal y escribe un usuario
   (por ejemplo `tarija1`), el nombre de la persona y una contraseña.
3. Entrégale el enlace del sistema, su usuario y su contraseña. Entra con el usuario, sin correo.

Desde **Equipo** también puedes cambiarle la contraseña, fijar el **descuento máximo** que pueden dar los vendedores
y **desactivar** a alguien que ya no trabaja contigo (ya no puede ni iniciar sesión).

## Qué ve cada persona

| | Dueño | Vendedor |
|---|---|---|
| Dashboard, inventario, drops, productos, equipo | Sí | No |
| Vender y catálogo | Cualquier sucursal | Solo la suya |
| Ventas | Todas, y puede anularlas | Solo las que él registró |
| Descargar catálogo, imagen y texto para clientes | Sí | Sí |
| Subir fotos y cambiar precios | Sí | No |
| Descuentos | Sin límite | Hasta el máximo que fijes en Equipo |
| Anular o editar ventas, reportes, asistente IA | Sí | No |

Estas reglas las aplica la base de datos, no solo la pantalla: aunque un vendedor intente saltarse el sistema, no puede leer ventas ajenas ni escribir en el inventario. Al registrar una venta, la base de datos comprueba el stock, usa el precio oficial y no deja vender más de lo que hay, incluso si dos vendedores venden la última prenda al mismo tiempo.

## Dominio propio (opcional)
Con un dominio como `dunnoclothing.com` (unos 10 a 15 USD al año) puedes tener `dunnoclothing.com/sistema`. En GitHub: **Settings → Pages → Custom domain**, y en tu registrador de dominios creas un registro `CNAME` que apunte a `fermedinaseg-cmyk.github.io`.

## Cuidados importantes
- **Proyecto gratuito de Supabase:** se pausa tras una semana sin uso. Este repositorio incluye un aviso automático (`mantener-activo.yml`) que lo consulta cada 3 días para evitarlo.
- **Copias de seguridad:** el plan gratuito no guarda copias automáticas. Descarga tus datos de vez en cuando: en Supabase, **Table Editor → docs → Export → CSV**. El plan Pro (25 USD al mes) las incluye.
- **Contraseñas:** usa una distinta para cada persona y cámbiala si alguien deja el equipo (o desactívalo en **Equipo**).

## Para quien programe

```
web/                 La página (HTML, CSS y JavaScript sin compilar)
  index.html         Tienda online (página principal)
  sistema/           Sistema interno (inicio de sesión)
  catalogo.html      Catálogo público para clientes (solo ver)
  js/tienda.js       Tienda: catálogo, carrito, compra, pedido
  config.js          Dirección y clave de Supabase, WhatsApp
  js/app.js          Pantallas y lógica
  js/store.js        Conexión con Supabase (datos, sesión, fotos)
supabase/schema.sql  Tablas, permisos, stock y funciones (registrar_venta, catalogo_publico)
supabase/tienda.sql  Pedidos de la tienda online (crear_pedido, consultar_pedido, pedido_cambiar_estado…)
supabase/pagos-qr.sql  Pago con QR automático (confirmación de pagos, solo para el servidor)
supabase/functions/pago-qr/  Función del servidor que habla con el Banco Económico
seed/                Datos iniciales: productos, inventario, historial y fotos
scripts/seed.mjs     Carga los datos iniciales en Supabase
.github/workflows/   Publicar sitio · Cargar datos iniciales · Mantener activo
```

Datos: una tabla `docs (coleccion, id, data jsonb)` guarda productos, drops, movimientos de stock, ventas e historial; `perfiles` guarda el rol y la sucursal de cada usuario. El stock se calcula siempre en la base de datos: ingresos y transferencias recibidas, menos transferencias enviadas y ventas no anuladas.

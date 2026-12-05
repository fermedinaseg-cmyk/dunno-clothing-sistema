// Cliente de la API Market del Banco Económico (Pago Simple con QR), v1.4.0.
// Todas las llamadas van al banco desde el servidor: las claves nunca llegan al navegador.

export interface Config {
  url: string;        // https://apimktdesa.baneco.com.bo/ApiGateway (pruebas) o https://apimkt.baneco.com.bo/ApiGateway
  usuario: string;
  clave: string;      // contraseña en texto: se cifra con la API del banco
  aesKey: string;     // llave AES de 256 bits entregada por el banco
  cuenta: string;     // cuenta donde se abonan los cobros: se cifra con la API del banco
}

export interface PagoQR {
  qrId: string; transactionId?: string; paymentDate?: string; paymentTime?: string;
  currency?: string; amount: number; senderBankCode?: string; senderName?: string;
  senderAccount?: string; description?: string; branchCode?: string;
}

const MIN = 60_000;

export class Baneco {
  private token = '';
  private tokenHasta = 0;
  private cifrados = new Map<string, string>();
  constructor(private cfg: Config) {}

  private base() { return this.cfg.url.replace(/\/+$/, ''); }

  private async pedir(ruta: string, init: RequestInit = {}, conToken = true): Promise<any> {
    const headers = new Headers(init.headers);
    if (conToken) headers.set('Authorization', 'Bearer ' + await this.obtenerToken());
    if (init.body) headers.set('Content-Type', 'application/json');
    const r = await fetch(this.base() + ruta, { ...init, headers, signal: AbortSignal.timeout(20_000) });
    const txt = await r.text();
    if (!r.ok) throw new Error(`Banco ${r.status} en ${ruta.split('?')[0]}: ${txt.slice(0, 200)}`);
    try { return JSON.parse(txt); } catch { return txt; }
  }

  // El banco cifra con su propia API (evita adivinar el modo AES). Se guarda en memoria.
  async cifrar(texto: string): Promise<string> {
    const c = this.cifrados.get(texto);
    if (c) return c;
    const q = new URLSearchParams({ text: texto, aesKey: this.cfg.aesKey });
    const r = await this.pedir('/api/authentication/encrypt?' + q, { method: 'GET' }, false);
    const v = String(typeof r === 'string' ? r : r?.text ?? r).trim().replace(/^"|"$/g, '');
    if (!v) throw new Error('El banco no devolvió el texto cifrado');
    this.cifrados.set(texto, v);
    return v;
  }

  async obtenerToken(): Promise<string> {
    if (this.token && Date.now() < this.tokenHasta) return this.token;
    const r = await this.pedir('/api/authentication/authenticate', {
      method: 'POST',
      body: JSON.stringify({ userName: this.cfg.usuario, password: await this.cifrar(this.cfg.clave) }),
    }, false);
    if (r?.responseCode !== 0 || !r?.token) throw new Error('No se pudo entrar a la API del banco: ' + (r?.message || 'sin token'));
    this.token = r.token;
    this.tokenHasta = Date.now() + 20 * MIN; // se renueva antes de que venza
    return this.token;
  }

  async generarQR(p: { transactionId: string; amount: number; description: string; dueDate: string; branchCode?: string }) {
    const r = await this.pedir('/api/qrsimple/generateQR', {
      method: 'POST',
      body: JSON.stringify({
        transactionId: p.transactionId,
        accountCredit: await this.cifrar(this.cfg.cuenta),
        currency: 'BOB',
        amount: Math.round(p.amount * 100) / 100,
        description: p.description.slice(0, 60),
        dueDate: p.dueDate,
        singleUse: true,       // un solo pago por QR
        modifyAmount: false,   // el banco rechaza pagos por otro monto
        ...(p.branchCode ? { branchCode: p.branchCode.slice(0, 5) } : {}),
      }),
    });
    if (r?.responseCode !== 0 || !r?.qrId) throw new Error('El banco no generó el QR: ' + (r?.message || 'sin respuesta'));
    return { qrId: String(r.qrId), qrImage: String(r.qrImage || '') };
  }

  // statusQrCode: 0 pendiente, 1 pagado, 9 anulado
  async estadoQR(qrId: string): Promise<{ estado: number; pago: PagoQR | null }> {
    const r = await this.pedir('/api/qrsimple/v2/statusQR/' + encodeURIComponent(qrId), { method: 'GET' });
    if (r?.responseCode !== 0) throw new Error('El banco no informó el estado del QR: ' + (r?.message || ''));
    const pagos: PagoQR[] = Array.isArray(r.payment) ? r.payment : r.payment ? [r.payment] : [];
    return { estado: Number(r.statusQrCode), pago: pagos.find((x) => String(x.qrId) === String(qrId)) || pagos[0] || null };
  }

  async anularQR(qrId: string) {
    const r = await this.pedir('/api/qrsimple/cancelQR', { method: 'DELETE', body: JSON.stringify({ qrId }) });
    if (r?.responseCode !== 0) throw new Error('El banco no anuló el QR: ' + (r?.message || ''));
  }
}

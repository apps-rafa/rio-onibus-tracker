// Chamada pela fila: acompanha o ônibus e envia a notificação na hora de sair ou de descer.
import { sendNotification } from 'web-push';
import { load } from '../lib/gps.js';
import { passo } from '../lib/acompanha.js';
import { agendar, handleNodeCallback } from '../lib/fila.js';

const SITE = 'https://rio-onibus-tracker.vercel.app';

export default handleNodeCallback(async msg => {
  let veiculos = null;
  try { const c = await load(); veiculos = c.veiculos; } catch (e) { console.warn('aviso: GPS fora do ar', e?.message || e); }
  const r = passo(msg, veiculos);
  if (!r.avisa) { await agendar(r.msg, r.espera); return; }
  const [titulo, texto] = r.avisa;
  try {
    await sendNotification(msg.push, JSON.stringify({ id: msg.id, titulo, texto }), {
      vapidDetails: { subject: SITE, publicKey: msg.chave.publica, privateKey: msg.chave.privada },
      TTL: 300, urgency: 'high', timeout: 8000
    });
    console.log('aviso: enviado', msg.n, titulo);
  } catch (e) {
    // 404/410: a pessoa desligou o aviso. Outros 4xx não melhoram tentando de novo.
    if (e.statusCode >= 400 && e.statusCode < 500 && e.statusCode !== 429) { console.log('aviso: não entregue', e.statusCode); return; }
    throw e;
  }
}, { retry: (_, m) => m.deliveryCount >= 5 ? { acknowledge: true } : { afterSeconds: 10 } });

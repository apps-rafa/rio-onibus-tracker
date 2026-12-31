// Liga o aviso de saída ou de descida: o app manda o ônibus, o ponto e para onde enviar a notificação.
// Para desligar, o app cancela a inscrição de notificações e o envio deixa de chegar.
import { monta } from '../lib/acompanha.js';
import { agendar } from '../lib/fila.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST' });
  const msg = monta(req.body);
  if (!msg) return res.status(400).json({ erro: 'Pedido inválido' });
  try {
    await agendar(msg, 20);
    res.status(202).json({ ok: true });
  } catch (e) {
    console.error('aviso: não agendou', e?.message || e);
    res.status(502).json({ erro: 'Não foi possível ligar o aviso' });
  }
}

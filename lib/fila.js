import { QueueClient } from '@vercel/queue';
const fila = new QueueClient();
export const { handleNodeCallback } = fila;
// A chave de idempotência evita dois acompanhamentos se a fila entregar a mesma mensagem duas vezes
export const agendar = (msg, segundos) => fila.send('aviso-saida', msg, {
  delaySeconds: segundos, retentionSeconds: 3600, idempotencyKey: `${msg.id}-${msg.passo}`
});

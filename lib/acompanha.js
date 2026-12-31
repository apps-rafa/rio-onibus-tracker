// Um passo do aviso de saída ou de descida: olha o ônibus e decide se avisa, desiste ou espera mais.
// Não há banco: todo o estado viaja na mensagem da fila.
import '../public/previsao.js';
const { FOLGA, agora, semSinal, anota, chegada, descendo, textos } = globalThis.Previsao;
const SUMIU = 300; // s sem ver o ônibus até desistir

export const DURA = 2 * 3600; // s: nenhum aviso passa disso

// Devolve { avisa: [titulo, texto] } ou { espera: segundos, msg: próxima mensagem }
export function passo(msg, veiculos) {
  const { n, ponto, andar, i } = msg, descer = msg.tipo === 'descer';
  const sumiu = () => ({ avisa: (descer ? textos.sumiuDescida : textos.sumiu)(n) });
  const st = msg.st.map(p => [0, '', p[0], p[1]]);
  const b = veiculos?.find(v => v.id === msg.bus && v.r === msg.linha);
  const trilha = b ? anota([...msg.trilha], b).slice(-30) : msg.trilha;
  const c = b && chegada(b, st, i, trilha);
  const prox = { ...msg, trilha, passo: msg.passo + 1 };
  if (agora() > msg.expira) return sumiu();
  if (c && descer) {
    if (descendo(c)) return { avisa: textos.desca(n, ponto, c.pontos) };
    return { espera: Math.min(120, Math.max(20, (c.min - 3) * 15)), msg: { ...prox, visto: agora() } };
  }
  if (c) {
    const folga = c.min - andar - FOLGA;
    if (folga <= 0) return { avisa: textos.saia(n, c.min, ponto, andar) };
    // longe: olha menos; perto: a cada 30 s
    return { espera: Math.min(300, Math.max(30, Math.round(folga * 20))), msg: { ...prox, visto: agora() } };
  }
  if (b && !semSinal(b)) return { avisa: descer ? textos.passouDescida(n, ponto) : textos.passou(n) };
  if (agora() - msg.visto > SUMIU) return sumiu();
  return { espera: 30, msg: prox };
}

// Só servidores de notificação conhecidos: evita que o endpoint seja usado para chamar outros sites
const PUSH = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
const b64 = (s, n) => typeof s === 'string' && /^[\w-]+=*$/.test(s) && Buffer.from(s, 'base64url').length === n;
const num = (x, a, b) => typeof x === 'number' && x >= a && x <= b;
const txt = (s, n) => typeof s === 'string' && s.length > 0 && s.length <= n;
const lugar = p => Array.isArray(p) && num(p[0], -24, -22) && num(p[1], -45, -42);

// Confere o pedido do app e monta a primeira mensagem. null se algo estiver errado.
export function monta(q) {
  try {
    const u = new URL(q.push.endpoint);
    if (u.protocol !== 'https:' || u.port || !PUSH.test(u.hostname) || q.push.endpoint.length > 1000) return null;
    if (!b64(q.push.keys.p256dh, 65) || !b64(q.push.keys.auth, 16)) return null;
    if (!b64(q.chave.publica, 65) || !b64(q.chave.privada, 32)) return null;
    if (!/^[\w-]{8,40}$/.test(q.id) || !txt(q.bus, 40) || !txt(q.linha, 40) || !txt(q.n, 20) || !txt(q.ponto, 120)) return null;
    if (!num(q.andar, 1, 120) || !Array.isArray(q.st) || q.st.length > 400 || !q.st.every(lugar)) return null;
    if (!Number.isInteger(q.i) || q.i < 0 || q.i >= q.st.length) return null;
    const trilha = (Array.isArray(q.trilha) ? q.trilha : []).slice(-30)
      .filter(t => num(t?.ts, agora() - 900, agora() + 60) && lugar([t.lat, t.lon])).map(t => ({ ts: t.ts, lat: t.lat, lon: t.lon }));
    return {
      id: q.id, tipo: q.tipo === 'descer' ? 'descer' : 'sair', bus: q.bus, linha: q.linha, n: q.n, ponto: q.ponto, andar: q.andar, i: q.i,
      st: q.st.map(p => [p[0], p[1]]), trilha, passo: 0, visto: agora(), expira: agora() + DURA,
      push: { endpoint: q.push.endpoint, keys: { p256dh: q.push.keys.p256dh, auth: q.push.keys.auth } },
      chave: { publica: q.chave.publica, privada: q.chave.privada }
    };
  } catch { return null; }
}

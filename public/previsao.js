'use strict';
/* Previsão de chegada. Usado pelo app (navegador) e pelos avisos de saída e descida (servidor). */
(() => {
  const SEM_SINAL = 180; // s sem atualizar = sem sinal
  const VEL_MEDIA = 15; // km/h para estimativas
  const FOLGA = 3; // min de sobra no ponto
  const agora = () => Date.now() / 1000;
  const semSinal = b => !b.ts || agora() - b.ts > SEM_SINAL;
  function dist(a, b, c, d) { // metros
    const R = 6371000, t = Math.PI / 180, x = (d - b) * t * Math.cos((a + c) / 2 * t), y = (c - a) * t;
    return Math.sqrt(x * x + y * y) * R;
  }
  // Acrescenta a posição atual à trilha dos últimos 10 min
  function anota(t, b) {
    if (!b.ts) return t;
    if (!t.length || b.ts > t[t.length - 1].ts) t.push({ ts: b.ts, lat: b.lat, lon: b.lon });
    while (t.length && b.ts - t[0].ts > 600) t.shift();
    return t;
  }
  // Ritmo do ônibus: média entre o que ele andou nos últimos minutos e a velocidade padrão
  function ritmo(t) {
    const seg = t.length > 1 ? t[t.length - 1].ts - t[0].ts : 0;
    if (seg < 120) return VEL_MEDIA;
    let m = 0;
    for (let k = 1; k < t.length; k++) { const x = dist(t[k - 1].lat, t[k - 1].lon, t[k].lat, t[k].lon); if (x > 20) m += x; }
    return (Math.min(45, Math.max(5, m / seg * 3.6)) + VEL_MEDIA) / 2;
  }
  // Distância e tempo do ônibus até o ponto i. null se já passou, está sem sinal ou fora do trajeto.
  // st: pontos do sentido, na ordem, como [id, nome, lat, lon]
  function chegada(b, st, i, trilha = []) {
    if (semSinal(b)) return null;
    let best = -1, bd = Infinity;
    for (let k = 0; k <= i; k++) { const x = dist(b.lat, b.lon, st[k][2], st[k][3]); if (x < bd) { bd = x; best = k; } }
    if (best < 0 || bd > 800) return null;
    // mais perto de um dos pontos seguintes = já passou
    if (best === i) for (let k = i + 1; k < st.length && k <= i + 6; k++) if (dist(b.lat, b.lon, st[k][2], st[k][3]) < bd) return null;
    if (best === i && i + 1 < st.length && dist(b.lat, b.lon, st[i + 1][2], st[i + 1][3]) < dist(st[i][2], st[i][3], st[i + 1][2], st[i + 1][3])) return null;
    let m = bd;
    for (let k = best + 1; k <= i; k++) m += dist(st[k - 1][2], st[k - 1][3], st[k][2], st[k][3]);
    const min = m / 1000 / ritmo(trilha) * 60 - Math.max(0, agora() - b.ts) / 60;
    return { b, m, pontos: i - best, min: Math.max(1, Math.round(min)) };
  }
  // Hora de avisar quem está dentro do ônibus e vai descer no ponto da previsão c
  const descendo = c => c.min <= 3 || c.pontos <= 1;
  // Buracos e ônibus colados num sentido. Ignora quem está nos terminais, onde é normal juntar.
  // Devolve { buraco: { min, de, ate }, colados: { n, em } }; de, ate e em são índices de pontos.
  function intervalos(bs, st) {
    const acum = [0];
    for (let k = 1; k < st.length; k++) acum.push(acum[k - 1] + dist(st[k - 1][2], st[k - 1][3], st[k][2], st[k][3]));
    const total = acum[acum.length - 1], pos = [];
    for (const b of bs) {
      if (semSinal(b)) continue;
      let k = 0, bd = Infinity;
      st.forEach((s, j) => { const x = dist(b.lat, b.lon, s[2], s[3]); if (x < bd) { bd = x; k = j; } });
      if (bd <= 800 && acum[k] > 500 && acum[k] < total - 500) pos.push({ k, m: acum[k], b });
    }
    pos.sort((x, y) => x.m - y.m);
    let buraco = null, colados = null, grupo = 1;
    for (let j = 1; j < pos.length; j++) {
      const a = pos[j - 1], c = pos[j], min = Math.round((c.m - a.m) / 1000 / VEL_MEDIA * 60);
      // buraco: 20 min ou mais e bem acima do espaço normal desta linha agora
      if (pos.length >= 3 && min >= 20 && c.m - a.m >= 2 * total / pos.length && min > (buraco?.min || 0)) buraco = { min, de: a.k, ate: c.k };
      grupo = dist(a.b.lat, a.b.lon, c.b.lat, c.b.lon) < 300 ? grupo + 1 : 1;
      if (grupo > (colados?.n || 1)) colados = { n: grupo, em: c.k };
    }
    return { buraco, colados };
  }
  const textos = {
    desca: (n, ponto, pontos) => [`Prepare-se para descer do ${n}`, pontos <= 1 ? `O próximo ponto é ${ponto}.` : `Faltam ${pontos} pontos para ${ponto}.`],
    passouDescida: (n, ponto) => ['Confira onde você está', `O ${n} já passou de ${ponto} ou saiu do trajeto.`],
    sumiuDescida: n => [`Perdi o sinal do ${n}`, 'O aviso de descida foi desligado. Fique de olho no caminho.'],
    saia: (n, min, ponto, andar) => [`Saia agora para pegar o ${n}`, `Chega em ~${min} min em ${ponto}. Você leva ${andar} min a pé.`],
    passou: n => [`O ${n} não vem mais ao seu ponto`, 'Ele já passou ou saiu do trajeto. Veja o próximo no app.'],
    sumiu: n => [`Perdi o sinal do ${n}`, 'O aviso de saída foi desligado. Veja o próximo no app.']
  };
  globalThis.Previsao = { SEM_SINAL, FOLGA, agora, semSinal, dist, anota, ritmo, chegada, descendo, intervalos, textos };
})();

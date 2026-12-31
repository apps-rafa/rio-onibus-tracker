'use strict';
/* Tô no Ponto — ônibus e BRT do Rio em tempo real. Dados: SMTR/Prefeitura do Rio. */

const { FOLGA, agora, semSinal, dist, anota, textos } = Previsao; // previsao.js, também usado no servidor
const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('tnp.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tnp.' + k, JSON.stringify(v)); } catch {} }
};
const norm = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Prende artigos e preposições à palavra seguinte, para a linha não terminar neles
const nb = s => String(s ?? '').replace(/(?<=^|\s)(a|o|as|os|e|ou|de|da|do|das|dos|em|na|no|nas|nos|num|numa|um|uma|com|para|por|pela|pelo|que|→)\s+/gi, '$1\u00a0');
const INTERVALO = 20000;
// Cores vivas, uma por linha no mapa (as cores oficiais costumam ser cinza ou repetidas)
const PALETA = ['#FF1744', '#2979FF', '#00C853', '#FF9100', '#D500F9', '#00B8D4', '#F50057', '#AEEA00'];
const TEXTO_ESCURO = new Set(['#AEEA00']);
const cores = {};
function corDe(id) {
  if (!cores[id]) {
    const usadas = new Set(Object.values(cores));
    cores[id] = PALETA.find(c => !usadas.has(c)) || PALETA[Object.keys(cores).length % PALETA.length];
  }
  return { cor: cores[id], tc: TEXTO_ESCURO.has(cores[id]) ? '#111' : '#fff' };
}

const S = {
  linhas: [], porId: new Map(), ativas: {},
  // lista: linhas guardadas no aparelho (chips). sel: as que estão ligadas no mapa agora.
  lista: [], sel: [], dados: new Map(), dir: {},
  onibus: [], obtido: 0, desatualizado: false,
  marcadores: new Map(), camadas: new Map(),
  seguir: null, selBus: null, selStop: null,
  opt: LS.get('opt', { rota: true, pontos: true, semSinal: false }),
  trilha: new Map(), aviso: null, // aviso de quando sair: { bus, linha, d, i, andar, visto }
  salvas: LS.get('salvas', []), recentes: LS.get('recentes', [])
};

/* ---------- mapa ---------- */
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([-22.91, -43.35], 11);
// Base limpa (cinza claro ou escuro, conforme o tema do aparelho) com nomes de ruas por cima
const ESCURO = matchMedia('(prefers-color-scheme: dark)').matches;
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_' + (ESCURO ? 'Dark' : 'Light') + '_Gray_';
L.tileLayer(ESRI + 'Base/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19, maxNativeZoom: 16,
  attribution: 'Mapa &copy; Esri · Dados: SMTR/Prefeitura do Rio'
}).addTo(map);
map.createPane('rotulos').style.zIndex = 390;
map.getPane('rotulos').style.pointerEvents = 'none';
const rotulos = L.tileLayer(ESRI + 'Reference/MapServer/tile/{z}/{y}/{x}', { pane: 'rotulos', maxZoom: 19, maxNativeZoom: 16 }).addTo(map);
// Os rótulos são transparentes: sem isto, os do zoom anterior ficam por baixo, ampliados
rotulos.on('load', () => setTimeout(() => rotulos._pruneTiles && rotulos._pruneTiles(), 700));
map.createPane('contornos').style.zIndex = 375;
map.createPane('rotas').style.zIndex = 380;
map.createPane('pontos').style.zIndex = 420;
map.on('zoomend', atualizaPontosVisiveis);
map.on('dragstart', () => { if (S.seguir) { S.seguir = null; renderSheet(); } });
map.on('click', () => { if (!$('#sheet').hidden) fecharSheet(); fecharSugestoes(); $('#camadas').hidden = true; });

// No iPhone, o app instalado às vezes recebe uma tela mais baixa que a real e sobra uma faixa vazia embaixo.
// Mede a faixa e estica o mapa e o painel até o fim da tela.
function medeFalta() {
  const f = screen.height - $('#regua').getBoundingClientRect().bottom;
  const falta = navigator.standalone && innerHeight > innerWidth && f > 0 && f <= 80 ? f : 0;
  document.documentElement.style.setProperty('--falta', falta + 'px');
  map.invalidateSize({ animate: false });
}
medeFalta();
addEventListener('resize', medeFalta);
addEventListener('pageshow', medeFalta);

/* ---------- dados ---------- */
async function carregaLinhas() {
  try {
    const r = await fetch('/data/linhas.json');
    const j = await r.json();
    S.linhas = j.linhas; S.validade = j.validade;
    LS.set('linhasCache', j);
  } catch {
    const j = LS.get('linhasCache', null);
    if (j) { S.linhas = j.linhas; S.validade = j.validade; }
  }
  S.linhas.forEach(l => S.porId.set(l.id, l));
}
async function carregaAtivas() {
  try {
    const j = await (await fetch('/api/gps?ativas=1')).json();
    S.ativas = j.ativas || {};
    // Linhas que rodam no GPS mas ainda não estão no GTFS oficial
    for (const id of Object.keys(S.ativas)) {
      if (S.porId.has(id)) continue;
      const m = id.match(/^[A-Z]0*([0-9A-Z]+?)[A-Z]{3}\d[A-Z]$/);
      const l = { id, n: m ? m[1] : id, nome: 'Linha sem itinerário oficial (só GPS)', desc: '', cor: '#475569', tc: '#ffffff', soGps: true };
      S.linhas.push(l); S.porId.set(id, l);
    }
    renderChips();
  } catch {}
}
async function dadosLinha(id) {
  if (S.dados.has(id)) return S.dados.get(id);
  const base = S.porId.get(id) || { id, n: id, nome: '', cor: '#475569', tc: '#fff' };
  let d = { ...base, dirs: [] };
  if (!base.soGps) {
    try { d = await (await fetch('/data/l/' + encodeURIComponent(id) + '.json')).json(); } catch {}
  }
  S.dados.set(id, d);
  return d;
}

/* ---------- busca ---------- */
const q = $('#q');
q.addEventListener('input', renderSugestoes);
q.addEventListener('focus', renderSugestoes);
q.addEventListener('keydown', e => {
  if (e.key === 'Enter') { const b = $('#sugestoes .sug[data-id]'); if (b) b.click(); }
  if (e.key === 'Escape') { q.blur(); fecharSugestoes(); }
});
function fecharSugestoes() { $('#sugestoes').hidden = true; }

function busca(txt) {
  const t = norm(txt).trim();
  if (!t) return [];
  const res = [];
  for (const l of S.linhas) {
    const n = norm(l.n), nome = norm(l.nome), desc = norm(l.desc);
    let score = 0;
    if (n === t || desc === t) score = 100;
    else if (n.startsWith(t)) score = 80 - n.length;
    else if (n.includes(t) || desc.startsWith(t)) score = 50;
    else if (t.length >= 3 && nome.includes(t)) score = 30;
    else if (t.length >= 3 && t.split(/\s+/).every(w => nome.includes(w))) score = 20;
    if (score) res.push([score + (S.ativas[l.id] ? 5 : 0), l]);
  }
  return res.sort((a, b) => b[0] - a[0]).slice(0, 40).map(x => x[1]);
}

function itemLinha(l) {
  const ativos = S.ativas[l.id];
  const na = S.sel.includes(l.id), guardada = S.lista.includes(l.id);
  return `<button class="sug" data-id="${esc(l.id)}">
    <span class="num" style="background:${esc(l.cor)};color:${esc(l.tc)}">${esc(l.n)}</span>
    <span><div class="nome">${esc(l.nome)}</div>${l.desc ? `<div class="sub">antiga ${esc(l.desc)}</div>` : ''}</span>
    <span class="live">${na ? '✓ no mapa' : guardada ? 'na lista' : ativos ? '● ' + ativos + ' rodando' : ''}</span></button>`;
}

function renderSugestoes() {
  const box = $('#sugestoes');
  const t = q.value;
  let html = '';
  if (t.trim()) {
    const r = busca(t);
    html = r.length ? r.map(itemLinha).join('') : '<div class="sec">Nenhuma linha encontrada</div>';
  } else {
    if (S.salvas.length) {
      html += '<div class="sec">Buscas salvas</div>' + S.salvas.map((s, i) => `<button class="sug" data-salva="${i}">
        <span class="num" style="background:#f59e0b;color:#fff">★</span>
        <span><div class="nome">${esc(s.nome)}</div><div class="sub">${s.ids.map(id => esc(S.porId.get(id)?.n || id)).join(' · ')}</div></span>
        <span class="live" data-del="${i}" style="color:var(--muted)">remover</span></button>`).join('');
    }
    const rec = S.recentes.filter(id => S.porId.has(id) && !S.lista.includes(id)).slice(0, 6);
    if (rec.length) html += '<div class="sec">Recentes</div>' + rec.map(id => itemLinha(S.porId.get(id))).join('');
  }
  box.innerHTML = html;
  box.hidden = !html;
}

$('#sugestoes').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) { e.stopPropagation(); S.salvas.splice(+del.dataset.del, 1); LS.set('salvas', S.salvas); renderSugestoes(); return; }
  const s = e.target.closest('[data-salva]');
  if (s) { definirSelecao(S.salvas[+s.dataset.salva].ids, true); q.value = ''; q.blur(); fecharSugestoes(); return; }
  const b = e.target.closest('[data-id]');
  if (!b) return;
  const id = b.dataset.id;
  if (S.sel.includes(id)) focar(() => enquadrarLinha(id)); else mostrarLinha(id, true);
  q.value = ''; q.blur(); fecharSugestoes();
});

$('#btnSalvar').addEventListener('click', () => {
  if (!S.sel.length) return;
  const chave = [...S.sel].sort().join(',');
  const i = S.salvas.findIndex(s => [...s.ids].sort().join(',') === chave);
  if (i >= 0) { S.salvas.splice(i, 1); }
  else {
    const sug = S.sel.map(id => S.porId.get(id)?.n || id).join(' + ');
    const nome = prompt('Nome para esta busca:', sug);
    if (nome === null) return;
    S.salvas.unshift({ nome: nome.trim() || sug, ids: [...S.sel] });
  }
  LS.set('salvas', S.salvas); renderChips();
});

/* ---------- seleção de linhas ---------- */
async function mostrarLinha(id, enquadrar) {
  if (S.sel.includes(id)) return;
  const nova = !S.lista.includes(id);
  if (nova) S.lista.push(id);
  S.sel.push(id);
  S.recentes = [id, ...S.recentes.filter(x => x !== id)].slice(0, 12); LS.set('recentes', S.recentes);
  renderChips(); salvaHash();
  if (nova) $('#chips').lastElementChild?.scrollIntoView({ block: 'nearest' });
  const d = await dadosLinha(id);
  desenhaLinha(d); aplicaVisibilidade(id); renderOnibus();
  if (S.selLinha === id) renderSheet();
  if (enquadrar && eu) focar();
  await atualizaGps();
  if (S.sel.includes(id) && !eu && (enquadrar || !linhaNaTela(id))) focar(() => enquadrarLinha(id));
}
function esconderLinha(id) {
  S.sel = S.sel.filter(x => x !== id);
  if (linhaDoPainel() === id) fecharSheet();
  aplicaVisibilidade(id); renderOnibus(); renderChips(); renderStatus(); salvaHash();
}
const linhaDoPainel = () => S.selLinha || S.selStop?.linha || (S.selBus && S.onibus.find(b => b.id === S.selBus)?.r) || null;
function removerLinha(id) {
  S.sel = S.sel.filter(x => x !== id);
  S.lista = S.lista.filter(x => x !== id);
  delete cores[id]; delete S.dir[id];
  if (S.aviso?.linha === id) defineAviso(null);
  const c = S.camadas.get(id); if (c) { c.rota.remove(); c.pontos.remove(); S.camadas.delete(id); }
  if (linhaDoPainel() === id) fecharSheet();
  S.onibus = S.onibus.filter(b => b.r !== id);
  renderOnibus(); renderChips(); renderStatus(); salvaHash();
}
async function definirSelecao(ids, enquadrar) {
  for (const id of [...S.sel]) if (!ids.includes(id)) esconderLinha(id);
  for (const id of ids) {
    if (!S.lista.includes(id)) S.lista.push(id);
    if (!S.sel.includes(id)) S.sel.push(id);
  }
  renderChips(); salvaHash();
  await Promise.all(ids.map(async id => { desenhaLinha(await dadosLinha(id)); aplicaVisibilidade(id); }));
  await atualizaGps();
  if (enquadrar) focar(enquadrarTudo);
}
// O foco do mapa é sempre a pessoa. O trajeto inteiro só é enquadrado quando não há localização.
let semLocal = false, plano = null, esperaLocal = null;
function focar(reserva) {
  clearTimeout(esperaLocal); plano = null;
  if (eu) { centraEu(map.getZoom() < 14 ? 15 : map.getZoom()); return; }
  if (watch == null || semLocal) { reserva(); return; }
  plano = reserva; // a localização ainda está chegando: espera um pouco antes de desistir
  esperaLocal = setTimeout(desisteLocal, 5000);
}
function desisteLocal() {
  clearTimeout(esperaLocal); semLocal = true;
  const f = plano; plano = null; f?.();
}
// Centraliza na parte livre do mapa, entre a busca e o painel
function centraEu(zoom) {
  const topo = $('#searchbox').getBoundingClientRect().bottom, painel = $('#sheet').offsetHeight;
  const p = map.project(eu.getLatLng(), zoom).add([0, (painel - topo) / 2]);
  map.setView(map.unproject(p, zoom), zoom);
}
function limitesLinha(id) {
  const c = S.camadas.get(id), ls = c ? c.rota.getLayers() : [];
  if (ls.length) return L.featureGroup(ls).getBounds();
  const bs = S.onibus.filter(b => b.r === id).map(b => [b.lat, b.lon]);
  return bs.length ? L.latLngBounds(bs) : null;
}
const margemBaixo = () => $('#sheet').hidden ? 200 : Math.max(200, $('#sheet').offsetHeight + 70);
function linhaNaTela(id) { const b = limitesLinha(id); return !b || map.getBounds().intersects(b); }
function enquadrarLinha(id) {
  const c = S.camadas.get(id);
  const bounds = c && c.rota.getLayers().length ? L.featureGroup(c.rota.getLayers()).getBounds() : null;
  const bs = S.onibus.filter(b => b.r === id).map(b => [b.lat, b.lon]);
  if (bounds && bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30], paddingTopLeft: [20, 130], paddingBottomRight: [20, margemBaixo()] });
  else if (bs.length) map.fitBounds(bs, { padding: [40, 40], paddingTopLeft: [20, 130], paddingBottomRight: [20, margemBaixo()], maxZoom: 15 });
}
function enquadrarTudo() {
  const ls = [];
  S.camadas.forEach((c, id) => { if (S.sel.includes(id)) c.rota.eachLayer(l => ls.push(l)); });
  if (ls.length) map.fitBounds(L.featureGroup(ls).getBounds(), { padding: [30, 30], paddingTopLeft: [20, 130], paddingBottomRight: [20, margemBaixo()] });
}

function renderChips() {
  // O primeiro da lista fica embaixo; o CSS empilha os demais para cima
  $('#chips').innerHTML = S.lista.map(id => {
    const l = { ...(S.porId.get(id) || { n: id }), ...corDe(id) };
    const on = S.sel.includes(id);
    const n = S.onibus.filter(b => b.r === id && visivel(b)).length;
    return `<div class="chip${on ? '' : ' off'}" style="--c:${esc(l.cor)};--t:${esc(l.tc)}">
      <button class="liga" data-chip="${esc(id)}" aria-pressed="${on}" aria-label="Linha ${esc(l.n)}">${esc(l.n)}${on ? `<span class="cnt">${n}</span>` : ''}</button>
      <button class="mais" data-mais="${esc(id)}" aria-label="Detalhes da linha ${esc(l.n)}">⋮</button></div>`;
  }).join('');
  const salvo = S.salvas.some(s => [...s.ids].sort().join(',') === [...S.sel].sort().join(','));
  $('#btnSalvar').hidden = !S.sel.length;
  $('#btnSalvar').classList.toggle('on', salvo);
}
$('#chips').addEventListener('click', e => {
  const m = e.target.closest('[data-mais]');
  if (m) { const id = m.dataset.mais; abrirLinha(id); if (S.sel.includes(id)) focar(() => enquadrarLinha(id)); else mostrarLinha(id, true); return; }
  const c = e.target.closest('[data-chip]');
  if (!c) return;
  const id = c.dataset.chip;
  if (S.sel.includes(id)) esconderLinha(id); else mostrarLinha(id);
});

/* ---------- trajeto e pontos ---------- */
function desenhaLinha(d) {
  if (!S.sel.includes(d.id) || S.camadas.has(d.id)) return;
  const rota = L.layerGroup(), pontos = L.layerGroup(), porDir = [];
  const { cor } = corDe(d.id);
  d.dirs.forEach(dir => {
    if (!dir.shape.length) return;
    // contorno branco por baixo + linha colorida; sentido de volta tracejado
    const contorno = L.polyline(dir.shape, { pane: 'contornos', color: '#fff', weight: 9, opacity: .9, interactive: false });
    const linha = L.polyline(dir.shape, { pane: 'rotas', color: cor, weight: 5, opacity: 1, dashArray: dir.d === 0 ? null : '10 9', lineCap: dir.d === 0 ? 'round' : 'butt' });
    rota.addLayer(contorno); rota.addLayer(linha);
    porDir.push({ d: dir.d, ls: [contorno, linha] });
    dir.stops.forEach((s, i) => {
      const m = L.circleMarker([s[2], s[3]], { pane: 'pontos', radius: 5, color: cor, weight: 3, fillColor: '#fff', fillOpacity: 1 });
      m._dir = dir.d;
      m.on('click', ev => { L.DomEvent.stopPropagation(ev); abrirPonto(d.id, dir.d, i); });
      pontos.addLayer(m);
    });
  });
  S.camadas.set(d.id, { rota, pontos, porDir });
  aplicaVisibilidade(d.id);
}
function aplicaVisibilidade(id) {
  const c = S.camadas.get(id); if (!c) return;
  if (!S.sel.includes(id)) { c.rota.remove(); c.pontos.remove(); return; }
  const ok = sentidoOk(id);
  if (S.opt.rota) {
    if (!map.hasLayer(c.rota)) c.rota.addTo(map);
    c.porDir.forEach(p => { const v = ok(p.d); p.ls[0].setStyle({ opacity: v ? .9 : 0 }); p.ls[1].setStyle({ opacity: v ? 1 : 0 }); });
  } else c.rota.remove();
  atualizaPontosVisiveis();
}
function atualizaPontosVisiveis() {
  const z = map.getZoom();
  S.camadas.forEach((c, id) => {
    const show = S.opt.pontos && z >= 14 && S.sel.includes(id);
    if (show && !map.hasLayer(c.pontos)) c.pontos.addTo(map);
    if (!show && map.hasLayer(c.pontos)) c.pontos.remove();
    if (show) {
      const ok = sentidoOk(id);
      c.pontos.eachLayer(m => m.setStyle({ opacity: ok(m._dir) ? 1 : 0, fillOpacity: ok(m._dir) ? 1 : 0 }));
    }
  });
}
function sentidoOk(id) { const f = S.dir[id]; return d => f == null || d == null || d === f; }

/* ---------- GPS ---------- */
let timer = null, carregando = null, ultimo = LS.get('ultimo', {});
async function atualizaGps() {
  // Se uma linha for ligada durante uma busca, espera a busca terminar e pede de novo
  while (carregando) await carregando;
  const ids = [...new Set([...S.sel, ...(S.aviso ? [S.aviso.linha] : [])])].sort();
  if (!ids.length) { renderStatus(); return; }
  carregando = buscaGps(ids);
  try { await carregando; } finally { carregando = null; }
  guardaTrilha(); await jaAvisado(); checaAviso();
  renderOnibus(); renderChips(); renderStatus();
  if (!$('#sheet').hidden) renderSheet();
}
async function buscaGps(ids) {
  try {
    const grupos = []; // a API aceita até 20 linhas por pedido
    for (let i = 0; i < ids.length; i += 20) grupos.push(ids.slice(i, i + 20));
    const rs = await Promise.all(grupos.map(async g => {
      const r = await fetch('/api/gps?r=' + encodeURIComponent(g.join(',')));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }));
    S.onibus = rs.flatMap(j => j.veiculos); S.obtido = Math.min(...rs.map(j => j.obtido));
    S.desatualizado = rs.some(j => j.desatualizado); S.offline = false;
    for (const id of ids) ultimo[id] = { veiculos: S.onibus.filter(b => b.r === id), obtido: S.obtido };
    for (const id of Object.keys(ultimo)) if (!S.lista.includes(id)) delete ultimo[id];
    LS.set('ultimo', ultimo);
  } catch {
    const cs = ids.map(id => ultimo[id]).filter(Boolean);
    if (cs.length) { S.onibus = cs.flatMap(c => c.veiculos); S.obtido = Math.min(...cs.map(c => c.obtido)); }
    S.offline = true;
  }
}
function agenda() {
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden || S.aviso) atualizaGps(); }, INTERVALO);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) atualizaGps(); });

const visivel = b => (S.opt.semSinal || !semSinal(b)) && sentidoOk(b.r)(b.d);
function idade(ts) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round(agora() - ts));
  if (s < 60) return s + ' s';
  if (s < 3600) return Math.round(s / 60) + ' min';
  return Math.round(s / 3600) + ' h';
}
const hora = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function iconeBus(b, l) {
  const sel = S.selBus === b.id;
  const rot = b.b == null ? 0 : b.b;
  const seta = b.b == null
    ? `<svg viewBox="0 0 34 34"><circle cx="17" cy="17" r="10" fill="${esc(l.cor)}"/></svg>`
    : `<svg viewBox="0 0 34 34" style="transform:rotate(${rot}deg)"><path d="M17 4 L27 28 L17 22 L7 28 Z" fill="${esc(l.cor)}"/></svg>`;
  return L.divIcon({
    className: '', iconSize: [34, 34], iconAnchor: [17, 17],
    html: `<div class="bus${semSinal(b) ? ' stale' : ''}${sel ? ' sel' : ''}"><div class="arrow">${seta}</div>
      <div class="tag" style="background:${esc(l.cor)};color:${esc(l.tc)}">${esc(l.n)}</div></div>`
  });
}
function renderOnibus() {
  const vivos = new Set();
  for (const b of S.onibus) {
    if (!S.sel.includes(b.r) || !visivel(b)) continue;
    vivos.add(b.id);
    const l = { ...(S.porId.get(b.r) || { n: '?' }), ...corDe(b.r) };
    let m = S.marcadores.get(b.id);
    if (!m) {
      m = L.marker([b.lat, b.lon], { icon: iconeBus(b, l), zIndexOffset: 500 }).addTo(map);
      m.on('click', ev => { L.DomEvent.stopPropagation(ev); abrirBus(m._busId); });
      S.marcadores.set(b.id, m);
    } else { m.setLatLng([b.lat, b.lon]); m.setIcon(iconeBus(b, l)); }
    m._busId = b.id;
    if (S.selBus === b.id) m.setZIndexOffset(1000); else m.setZIndexOffset(500);
  }
  for (const [id, m] of S.marcadores) if (!vivos.has(id)) { m.remove(); S.marcadores.delete(id); }
  if (S.seguir) {
    const b = S.onibus.find(x => x.id === S.seguir);
    if (b) map.panTo([b.lat, b.lon], { animate: true });
  }
}
function renderStatus() {
  const el = $('#status');
  el.classList.toggle('aviso', !!S.aviso);
  if (S.aviso) {
    const a = S.aviso, st = sentidoDe(a.linha, a.d)?.stops, b = S.onibus.find(x => x.id === a.bus), c = st && b && chegada(b, st, a.i);
    el.hidden = false; el.classList.remove('warn');
    el.textContent = `${S.porId.get(a.linha)?.n || ''} · ${c ? `sair em ~${Math.max(0, c.min - a.andar - FOLGA)} min` : 'procurando o sinal do ônibus'}`;
    return;
  }
  if (!S.sel.length) { el.hidden = true; return; }
  const n = S.onibus.filter(b => S.sel.includes(b.r) && visivel(b)).length;
  el.hidden = false;
  el.classList.toggle('warn', !!(S.offline || S.desatualizado));
  el.textContent = S.offline || S.desatualizado
    ? `Sem conexão com a prefeitura · últimos dados das ${S.obtido ? hora(S.obtido) : '—'}`
    : `${n} ônibus · atualizado às ${S.obtido ? hora(S.obtido) : '—'}`;
}

/* ---------- painel inferior ---------- */
function abrirBus(id) { S.selBus = id; S.selStop = null; S.selLinha = null; renderOnibus(); renderSheet(); salvaHash(); }
function abrirLinha(id) { S.selLinha = id; S.selBus = null; S.selStop = null; S.seguir = null; renderOnibus(); renderSheet(); }
function abrirPonto(linha, d, i) { S.selStop = { linha, d, i }; S.selBus = null; S.selLinha = null; S.seguir = null; renderOnibus(); renderSheet(); }
function fecharSheet() {
  $('#sheet').hidden = true; ajustaPainel();
  S.selBus = null; S.selStop = null; S.selLinha = null; S.seguir = null; renderOnibus(); salvaHash();
}
function headsign(rid, d) {
  const dd = S.dados.get(rid);
  return dd?.dirs.find(x => x.d === d)?.h || '';
}

function renderSheet() {
  const body = $('#sheetBody');
  let html = '';
  if (S.selBus) {
    const b = S.onibus.find(x => x.id === S.selBus);
    if (!b) { html = `<div class="sh-head"><div class="sh-title">Ônibus ${esc(S.selBus)} sem posição agora</div><button class="sh-close" data-a="fechar">✕</button></div>`; }
    else {
      const l = { ...(S.porId.get(b.r) || { n: '?', nome: '' }), ...corDe(b.r) };
      const h = headsign(b.r, b.d);
      const seg = S.seguir === b.id;
      html = `<div class="sh-head"><span class="badge" style="background:${esc(l.cor)};color:${esc(l.tc)}">${esc(l.n)}</span>
        <div><div class="sh-title">${h ? 'Sentido ' + esc(h) : esc(l.nome)}</div><div class="sh-sub">Ônibus ${esc(b.id)}${semSinal(b) ? ' · sem sinal' : ''}</div></div>
        <button class="sh-close" data-a="fechar">✕</button></div>
        ${htmlTempo(b.r, b.d, b)}
        <div class="grid">
          <div class="cell"><b>${b.v == null ? '—' : b.v + ' km/h'}</b><span>velocidade</span></div>
          <div class="cell"><b>${idade(b.ts)}</b><span>último sinal</span></div>
          <div class="cell"><b>${b.ts ? new Date(b.ts * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—'}</b><span>horário do GPS</span></div>
        </div>
        <div class="acts">
          <button class="btn ${seg ? '' : 'pri'}" data-a="seguir">${seg ? 'Parar de seguir' : 'Seguir no mapa'}</button>
          <button class="btn zap" data-a="share">
            <svg viewBox="0 0 24 24"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"/></svg>Compartilhar</button>
        </div>`;
    }
  } else if (S.selStop) {
    const { linha, d, i } = S.selStop;
    const dd = S.dados.get(linha), dir = dd?.dirs.find(x => x.d === d);
    const s = dir?.stops[i];
    if (s) {
      const l = { ...S.porId.get(linha), ...corDe(linha) };
      const prox = proximos(linha, d, i);
      html = `<div class="sh-head"><span class="badge" style="background:${esc(l.cor)};color:${esc(l.tc)}">${esc(l.n)}</span>
        <div><div class="sh-title">${esc(s[1])}</div><div class="sh-sub">Ponto · sentido ${esc(dir.h)}</div></div>
        <button class="sh-close" data-a="fechar">✕</button></div>
        ${prox.length ? `<ul class="prox">${prox.map(p => `<li><span>Ônibus ${esc(p.b.id)}</span><span style="color:var(--muted)">${p.pontos} ${p.pontos === 1 ? 'ponto' : 'pontos'} · ${(p.m / 1000).toFixed(1)} km</span><span class="min">~${p.min} min</span></li>`).join('')}</ul>`
          : '<p class="sh-sub" style="margin-top:12px">Nenhum ônibus desta linha vindo para este ponto agora.</p>'}
        <p class="nota">${nb('Estimativa pela distância no trajeto e pelo ritmo do ônibus. A prefeitura não publica previsão oficial.')}</p>`;
    }
  } else if (S.selLinha) {
    const id = S.selLinha, dd = S.dados.get(id), l0 = S.porId.get(id) || dd, l = l0 && { ...l0, ...corDe(id) };
    if (l) {
      const ns = d => S.onibus.filter(b => b.r === id && (d == null || b.d === d) && (S.opt.semSinal || !semSinal(b))).length;
      const f = S.dir[id];
      html = `<div class="sh-head"><span class="badge" style="background:${esc(l.cor)};color:${esc(l.tc)}">${esc(l.n)}</span>
        <div><div class="sh-title">${esc(l.nome)}</div><div class="sh-sub">${ns(null)} ônibus rodando${l.desc ? ' · antiga ' + esc(l.desc) : ''}</div></div>
        <button class="sh-close" data-a="fechar">✕</button></div>
        <div class="sh-linha">${dd?.dirs?.length > 1 ? `<div class="seg">
          ${dd.dirs.map(x => { const on = f == null || f === x.d; return `<button data-dir="${x.d}" class="${on ? 'on' : ''}" aria-pressed="${on}">${esc(nb('→ ' + x.h))}\u00a0(${ns(x.d)})</button>`; }).join('')}
        </div>` : dd?.dirs?.length ? `<p class="sh-sub">${esc(nb('→ ' + dd.dirs[0].h))}</p>` : !dd ? '' : `<p class="sh-sub">${nb('Esta linha aparece no GPS, mas ainda não tem itinerário publicado pela prefeitura.')}</p>`}
          <button class="sh-close" data-a="remover" aria-label="Remover a linha ${esc(l.n)} da lista" title="Remover da lista"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg></button></div>
        ${(dd?.dirs || []).filter(x => f == null || f === x.d).map(x => htmlTempo(id, x.d, null, dd.dirs.length > 1)).join('')}
        <p class="nota">${nb('Toque num ponto ou num ônibus para ver detalhes.')}</p>`;
    }
  }
  if (!html) { fecharSheet(); return; }
  body.innerHTML = html;
  $('#sheet').hidden = false; ajustaPainel();
}
// O painel empurra para cima os chips, os botões e o aviso (ver --painel no CSS)
function ajustaPainel() { document.documentElement.style.setProperty('--painel', $('#sheet').offsetHeight + 'px'); }
new ResizeObserver(ajustaPainel).observe($('#sheet')); // giro da tela e quebras de texto
$('#sheet').addEventListener('click', e => {
  const a = e.target.closest('[data-a]')?.dataset.a;
  const av = e.target.closest('[data-aviso]');
  if (av) { alternaAviso(JSON.parse(av.dataset.aviso)); return; }
  const dbtn = e.target.closest('[data-dir]');
  if (dbtn) {
    // Cada sentido liga e desliga sozinho. Sem S.dir, os dois estão ligados.
    // Um sempre fica ligado: desligar o único ativo passa para o outro.
    const id = S.selLinha, v = +dbtn.dataset.dir;
    if (S.dir[id] == null || S.dir[id] === v) S.dir[id] = 1 - v; else delete S.dir[id];
    aplicaVisibilidade(id); renderOnibus(); renderChips(); renderStatus(); renderSheet(); salvaEstado(); return;
  }
  if (a === 'fechar') fecharSheet();
  if (a === 'remover') { const id = S.selLinha; fecharSheet(); removerLinha(id); }
  if (a === 'seguir') {
    S.seguir = S.seguir === S.selBus ? null : S.selBus;
    if (S.seguir) { const b = S.onibus.find(x => x.id === S.seguir); if (b) map.setView([b.lat, b.lon], Math.max(map.getZoom(), 16)); }
    renderSheet();
  }
  if (a === 'share') compartilhar();
});

function guardaTrilha() {
  for (const b of S.onibus) S.trilha.set(b.id, anota(S.trilha.get(b.id) || [], b));
}
const chegada = (b, st, i) => Previsao.chegada(b, st, i, S.trilha.get(b.id));
function proximos(linha, d, i) {
  const st = S.dados.get(linha).dirs.find(x => x.d === d).stops;
  return S.onibus.filter(b => b.r === linha && (b.d == null || b.d === d))
    .map(b => chegada(b, st, i)).filter(Boolean).sort((a, b) => a.min - b.min).slice(0, 5);
}

/* ---------- ponto mais perto e aviso de saída ---------- */
const LONGE = 3000; // m: além disso, não faz sentido ir a pé
const nomePonto = s => String(s || '').replace(/^BRS[^:]*:\s*/, '');
const metrosAte = s => { const p = eu.getLatLng(); return dist(p.lat, p.lng, s[2], s[3]); };
const minAPe = m => Math.max(1, Math.ceil(m * 1.3 / 75)); // ruas dão voltas; 4,5 km/h
function sentidoDe(linha, d) {
  const ds = S.dados.get(linha)?.dirs || [];
  return ds.find(x => x.d === d) || (d == null && ds.length === 1 ? ds[0] : null);
}
// Tempo até o ponto mais perto de mim: de um ônibus (b) ou do próximo da linha
function estimativa(linha, d, b) {
  const dir = sentidoDe(linha, d);
  if (!eu || !dir?.stops.length) return null;
  const st = dir.stops, a = S.aviso;
  if (a && a.linha === linha && a.d === dir.d && !b) b = S.onibus.find(x => x.id === a.bus);
  const ps = st.map((s, i) => ({ i, m: metrosAte(s) })).sort((x, y) => x.m - y.m);
  // pontos quase tão perto também servem (linha circular ou ônibus que acabou de passar)
  let cand = ps.filter(p => p.m <= ps[0].m + 150);
  if (a && b && a.bus === b.id) cand = ps.filter(p => p.i === a.i);
  for (const p of cand) {
    const c = b ? chegada(b, st, p.i) : proximos(linha, dir.d, p.i)[0];
    if (c) return { ...c, i: p.i, d: dir.d, nome: nomePonto(st[p.i][1]), longe: p.m, andar: minAPe(p.m) };
  }
  return { nada: true, nome: nomePonto(st[ps[0].i][1]), longe: ps[0].m, andar: minAPe(ps[0].m) };
}
const SINO = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>';
function htmlTempo(linha, d, b, comSentido) {
  const e = estimativa(linha, d, b);
  if (!e) return '';
  const pre = comSentido ? '→ ' + sentidoDe(linha, d).h + ' · ' : '';
  const km = (e.longe / 1000).toFixed(1).replace('.', ',') + ' km';
  const perto = e.longe > LONGE ? `ponto mais perto, a ${km} de você` : `ponto mais perto · ${e.andar} min a pé`;
  if (e.nada) return `<div class="eta"><b>—</b><div><div>${esc(nb(pre + e.nome))}</div><small>${esc(nb((b ? 'já passou do ' : 'nenhum ônibus vindo ao ') + 'ponto mais perto'))}</small></div></div>`;
  const on = S.aviso?.bus === e.b.id && S.aviso.i === e.i, folga = e.min - e.andar - FOLGA;
  const info = on ? `sair em ~${Math.max(0, folga)} min`
    : e.longe <= LONGE && folga <= 0 ? `${e.andar} min a pé · ${e.min >= e.andar ? 'saia agora' : 'não dá tempo a pé'}` : perto;
  const botao = on || (e.longe <= LONGE && folga > 0)
    ? `<button class="avisar${on ? ' on' : ''}" data-aviso="${esc(JSON.stringify({ bus: e.b.id, linha, d: e.d, i: e.i }))}" aria-pressed="${on}" aria-label="Avisar quando eu devo sair">${SINO}${on ? 'Avisando' : 'Avisar'}</button>` : '';
  return `<div class="eta"><b>~${e.min} min</b><div><div>${esc(nb(pre + e.nome))}</div><small>${esc(nb(info))}</small></div>${botao}</div>`;
}

let trava = null, som = null;
async function telaAcesa() {
  // Sem o acompanhamento no servidor, o aviso depende do app aberto: mantém a tela acesa
  if (!S.aviso || S.aviso.servidor || document.hidden || trava || !navigator.wakeLock) return;
  try { trava = await navigator.wakeLock.request('screen'); trava.addEventListener('release', () => { trava = null; }); } catch {}
  if (!S.aviso || S.aviso.servidor) trava?.release();
}
document.addEventListener('visibilitychange', telaAcesa);

// Acompanhamento no servidor: funciona com o app fechado. Cada aviso cria a própria chave,
// e desligar é cancelar a inscrição (o envio seguinte não chega a ninguém).
const comPrazo = (p, ms) => Promise.race([p, new Promise((_, n) => setTimeout(() => n(new Error('demorou')), ms))]);
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function desligaServidor() {
  try { const r = await navigator.serviceWorker?.getRegistration(); await (await r?.pushManager?.getSubscription())?.unsubscribe(); } catch {}
}
async function ligaServidor(a) {
  const reg = await comPrazo(navigator.serviceWorker.ready, 5000);
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publica = await crypto.subtle.exportKey('raw', par.publicKey);
  const { d: privada } = await crypto.subtle.exportKey('jwk', par.privateKey);
  const push = (await comPrazo(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publica }), 10000)).toJSON();
  const st = sentidoDe(a.linha, a.d).stops;
  const r = await fetch('/api/aviso', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      id: a.id, bus: a.bus, linha: a.linha, n: S.porId.get(a.linha)?.n || a.linha, ponto: nomePonto(st[a.i][1]), andar: a.andar, i: a.i,
      st: st.slice(0, a.i + 7).map(p => [p[2], p[3]]), trilha: S.trilha.get(a.bus) || [], chave: { publica: b64url(publica), privada }, push
    })
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
}
// O servidor já avisou? O service worker deixa anotado, porque o app podia estar fechado.
async function jaAvisado() {
  if (!S.aviso?.servidor) return;
  try {
    const r = await (await caches.open('tnp-aviso')).match('/avisado');
    if (r && await r.text() === S.aviso.id) defineAviso(null);
  } catch {}
}
navigator.serviceWorker?.addEventListener('message', e => {
  const m = e.data?.aviso;
  if (!m || S.aviso?.id !== m.id) return;
  defineAviso(null); toca(m.titulo, m.texto, true);
});
function defineAviso(a) {
  if (!a && S.aviso) desligaServidor();
  S.aviso = a; LS.set('aviso', a);
  if (a && !a.servidor) telaAcesa(); else trava?.release();
  renderStatus(); if (!$('#sheet').hidden) renderSheet();
}
async function alternaAviso(a) {
  if (S.aviso?.bus === a.bus && S.aviso.i === a.i) { defineAviso(null); mostraToast('Aviso desligado.', 3000); return; }
  const s = sentidoDe(a.linha, a.d).stops[a.i];
  const meu = { ...a, id: b64url(crypto.getRandomValues(new Uint8Array(12))), andar: minAPe(metrosAte(s)), visto: agora() };
  defineAviso(meu);
  // o som só é liberado pelo navegador a partir de um toque
  try { som = som || new (window.AudioContext || window.webkitAudioContext)(); som.resume(); } catch {}
  let perm = 'denied';
  try { perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission; } catch {}
  let ok = false;
  if (perm === 'granted') try { await ligaServidor(meu); ok = true; } catch (e) { console.warn('aviso no servidor:', e.message); }
  if (S.aviso?.id !== meu.id) { if (!S.aviso) desligaServidor(); return; } // desligou enquanto ligava
  if (ok) defineAviso({ ...S.aviso, servidor: true });
  mostraToast(nb(ok ? 'Aviso ligado. Pode fechar o app: a notificação chega na hora de sair.'
    : perm === 'granted' ? 'Aviso ligado. Deixe o app aberto na tela até ele tocar.'
    : 'Aviso ligado, mas as notificações estão bloqueadas. Deixe o app aberto na tela até ele tocar.'), 7000);
}
function checaAviso() {
  const a = S.aviso; if (!a) return;
  const st = sentidoDe(a.linha, a.d)?.stops, s = st?.[a.i]; if (!s) return;
  const n = S.porId.get(a.linha)?.n || '', b = S.onibus.find(x => x.id === a.bus);
  const c = b && chegada(b, st, a.i);
  if (c) {
    a.visto = agora();
    if (eu) a.andar = minAPe(metrosAte(s));
    LS.set('aviso', a);
    if (c.min - a.andar - FOLGA > 0) return;
    defineAviso(null);
    const [t, x] = textos.saia(n, c.min, nomePonto(s[1]), a.andar);
    toca(eu && metrosAte(s) < 100 ? `${n} está chegando` : t, x);
  } else if (b && !semSinal(b)) {
    defineAviso(null);
    toca(...textos.passou(n));
  } else if (agora() - a.visto > 240) {
    defineAviso(null);
    toca(...textos.sumiu(n));
  }
}
function toca(titulo, texto, jaNotificou) {
  mostraToast(nb(`${titulo}. ${texto}`), 0);
  try { navigator.vibrate?.([400, 200, 400, 200, 400]); } catch {}
  try {
    [0, .35, .7].forEach(t => {
      const o = som.createOscillator(), g = som.createGain();
      o.frequency.value = 880; g.gain.value = .25; o.connect(g).connect(som.destination);
      o.start(som.currentTime + t); o.stop(som.currentTime + t + .2);
    });
  } catch {}
  if (!jaNotificou && window.Notification?.permission === 'granted') navigator.serviceWorker?.ready
    .then(r => r.showNotification(titulo, { body: texto, tag: 'saida', renotify: true, requireInteraction: true, icon: '/icon.svg', vibrate: [400, 200, 400] })).catch(() => {});
}
let fechaToast = null;
function mostraToast(t, ms) {
  clearTimeout(fechaToast);
  $('#toast').textContent = t; $('#toast').hidden = false;
  if (ms) fechaToast = setTimeout(() => { $('#toast').hidden = true; }, ms);
}
$('#toast').addEventListener('click', () => { $('#toast').hidden = true; });
$('#status').addEventListener('click', () => { if (S.aviso && S.onibus.some(b => b.id === S.aviso.bus)) abrirBus(S.aviso.bus); });

async function compartilhar() {
  const b = S.onibus.find(x => x.id === S.selBus); if (!b) return;
  const l = S.porId.get(b.r) || { n: '?' };
  const h = headsign(b.r, b.d);
  const link = `${location.origin}/#l=${encodeURIComponent(b.r)}&b=${encodeURIComponent(b.id)}`;
  const txt = `Ônibus ${l.n}${h ? ' sentido ' + h : ''} (${b.id}) está aqui agora: https://maps.google.com/?q=${b.lat},${b.lon}\nAcompanhe ao vivo: ${link}`;
  if (navigator.share) { try { await navigator.share({ text: txt }); return; } catch {} }
  window.open('https://wa.me/?text=' + encodeURIComponent(txt), '_blank');
}

/* ---------- camadas e localização ---------- */
$('#btnCamadas').addEventListener('click', e => { e.stopPropagation(); $('#camadas').hidden = !$('#camadas').hidden; });
$('#optRota').checked = S.opt.rota; $('#optPontos').checked = S.opt.pontos; $('#optSemSinal').checked = S.opt.semSinal;
$('#camadas').addEventListener('change', () => {
  S.opt = { rota: $('#optRota').checked, pontos: $('#optPontos').checked, semSinal: $('#optSemSinal').checked };
  LS.set('opt', S.opt);
  S.camadas.forEach((_, id) => aplicaVisibilidade(id));
  renderOnibus(); renderChips(); renderStatus();
});
let eu = null, watch = null;
// Liga sozinha ao abrir o app; pelo botão, também centraliza e avisa se não der
function ligaLocal(peloBotao) {
  if (!navigator.geolocation) { if (peloBotao) alert('Localização não disponível neste aparelho.'); return; }
  if (watch != null) return;
  let primeira = true;
  watch = navigator.geolocation.watchPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude];
    if (!eu) eu = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false, zIndexOffset: 2000 }).addTo(map);
    else eu.setLatLng(ll);
    $('#btnLocal').classList.add('on');
    clearTimeout(esperaLocal); plano = null; semLocal = false;
    if (primeira && !$('#sheet').hidden) renderSheet();
    // quem abriu o link de um ônibus continua vendo o ônibus
    if (primeira && (peloBotao || !(S.seguir || S.selBus || leHash().b))) centraEu(peloBotao ? 16 : 15);
    primeira = false;
  }, e => {
    if (!eu) desisteLocal();
    // Sem sinal por um instante: continua tentando. Só desiste se a permissão foi negada.
    if (e.code === e.PERMISSION_DENIED) {
      navigator.geolocation.clearWatch(watch); watch = null;
      if (eu) { eu.remove(); eu = null; }
      $('#btnLocal').classList.remove('on');
    }
    if (peloBotao && !eu) alert(e.code === e.PERMISSION_DENIED
      ? 'A localização está bloqueada. Libere nas permissões do navegador ou do app.'
      : 'Não consegui pegar sua localização.');
    peloBotao = false;
  }, { enableHighAccuracy: true });
}
$('#btnLocal').addEventListener('click', () => {
  if (eu) { centraEu(Math.max(map.getZoom(), 16)); return; }
  if (watch != null) { navigator.geolocation.clearWatch(watch); watch = null; }
  ligaLocal(true);
});

/* ---------- lista guardada no aparelho ---------- */
function salvaEstado() { LS.set('estado', { lista: S.lista, sel: S.sel, dir: S.dir, cores }); }
function leEstado() {
  const e = LS.get('estado', null);
  if (e) { S.lista = e.lista || []; S.dir = e.dir || {}; Object.assign(cores, e.cores); }
  // versões antigas guardavam um registro por combinação de linhas e enchiam o armazenamento
  try { Object.keys(localStorage).filter(k => k.startsWith('tnp.ultimo:')).forEach(k => localStorage.removeItem(k)); } catch {}
  return (e?.sel || []).filter(id => S.lista.includes(id));
}

/* ---------- link compartilhável ---------- */
function salvaHash() {
  salvaEstado();
  const p = new URLSearchParams();
  if (S.sel.length) p.set('l', S.sel.join(','));
  if (S.selBus) p.set('b', S.selBus);
  const h = p.toString();
  history.replaceState(null, '', h ? '#' + h.replace(/%2C/g, ',') : location.pathname);
}
function leHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  return { l: (p.get('l') || '').split(',').filter(Boolean), b: p.get('b') };
}

/* ---------- início ---------- */
(async function init() {
  await carregaLinhas();
  const h = leHash(), ligadas = leEstado();
  const abrir = h.l.length ? h.l : ligadas;
  carregaAtivas(); ligaLocal(false);
  const av = LS.get('aviso', null); // o app foi fechado com um aviso ligado há pouco
  if (av && agora() - av.visto < 1800) { try { await dadosLinha(av.linha); S.aviso = av; telaAcesa(); atualizaGps(); } catch {} } else LS.set('aviso', null);
  // Um link compartilhado manda no que aparece; sem link, volta como estava
  if (abrir.length) {
    await definirSelecao(abrir, !h.b);
    if (h.b) { abrirBus(h.b); S.seguir = h.b; const b = S.onibus.find(x => x.id === h.b); if (b) map.setView([b.lat, b.lon], 16); renderSheet(); }
  }
  renderChips(); renderStatus(); agenda();
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();

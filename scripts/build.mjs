// Baixa o GTFS da SMTR e gera arquivos JSON pequenos por linha em public/data.
import { unzipSync, strFromU8 } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('public/data');
const URL_GTFS = 'https://dados.mobilidade.rio/gtfs/schedule';

function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  const h = rows.shift();
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}

// Percorre um CSV grande linha a linha (sem aspas), chamando fn(campos)
function eachLine(text, fn) {
  let start = text.indexOf('\n') + 1;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end).replace(/\r$/, '');
    if (line) fn(line.split(','));
    start = end + 1;
  }
}
function headerOf(text) { return text.slice(0, text.indexOf('\n')).replace(/^﻿/, '').trim().split(','); }

// Douglas-Peucker simples em graus (suficiente para desenhar no mapa)
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py, d = ex * ex + ey * ey;
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol * tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const r5 = x => Math.round(x * 1e5) / 1e5;

console.log('Baixando GTFS…');
const res = await fetch(URL_GTFS);
if (!res.ok) throw new Error('GTFS HTTP ' + res.status);
const want = ['routes.txt', 'trips.txt', 'stops.txt', 'stop_times.txt', 'shapes.txt', 'feed_info.txt'];
const zip = unzipSync(new Uint8Array(await res.arrayBuffer()), { filter: f => want.includes(f.name) });
const txt = name => strFromU8(zip[name]);

const routes = parseCSV(txt('routes.txt'));
const trips = parseCSV(txt('trips.txt'));
const stops = parseCSV(txt('stops.txt'));
const feed = parseCSV(txt('feed_info.txt'))[0] || {};
const stopById = new Map(stops.map(s => [s.stop_id, s]));
console.log(`${routes.length} linhas, ${trips.length} viagens, ${stops.length} pontos`);

// 1ª passada em stop_times: quantas paradas tem cada viagem
const stText = txt('stop_times.txt');
delete zip['stop_times.txt'];
const sth = headerOf(stText);
const iTrip = sth.indexOf('trip_id'), iStop = sth.indexOf('stop_id'), iSeq = sth.indexOf('stop_sequence');
const count = new Map();
eachLine(stText, v => count.set(v[iTrip], (count.get(v[iTrip]) || 0) + 1));

// Viagem representativa por linha+sentido: a com mais paradas, preferindo dia útil
const best = new Map();
for (const t of trips) {
  const key = t.route_id + '|' + (t.direction_id || '0');
  const c = (count.get(t.trip_id) || 0) + (t.service_id === 'U_REG' ? 0.5 : 0);
  const cur = best.get(key);
  if (!cur || c > cur.c) best.set(key, { c, trip: t });
}
const chosen = new Map([...best.values()].map(b => [b.trip.trip_id, []]));
eachLine(stText, v => { const a = chosen.get(v[iTrip]); if (a) a.push([+v[iSeq], v[iStop]]); });

// Shapes só das viagens escolhidas
const needShapes = new Set([...best.values()].map(b => b.trip.shape_id).filter(Boolean));
const shapes = new Map();
const shText = txt('shapes.txt');
const shh = headerOf(shText);
const sId = shh.indexOf('shape_id'), sSeq = shh.indexOf('shape_pt_sequence'), sLat = shh.indexOf('shape_pt_lat'), sLon = shh.indexOf('shape_pt_lon');
eachLine(shText, v => {
  if (!needShapes.has(v[sId])) return;
  if (!shapes.has(v[sId])) shapes.set(v[sId], []);
  shapes.get(v[sId]).push([+v[sSeq], +v[sLat], +v[sLon]]);
});

fs.mkdirSync(path.join(OUT, 'l'), { recursive: true });
const index = [];
for (const r of routes) {
  const dirs = [];
  for (const d of ['0', '1']) {
    const b = best.get(r.route_id + '|' + d);
    if (!b) continue;
    const t = b.trip;
    const st = (chosen.get(t.trip_id) || []).sort((a, c) => a[0] - c[0])
      .map(([, id]) => { const s = stopById.get(id); return s ? [id, s.stop_name, r5(+s.stop_lat), r5(+s.stop_lon)] : null; })
      .filter(Boolean);
    const raw = (shapes.get(t.shape_id) || []).sort((a, c) => a[0] - c[0]).map(p => [p[1], p[2]]);
    const shape = simplify(raw, 0.00004).map(([a, c]) => [r5(a), r5(c)]);
    dirs.push({ d: +d, h: t.trip_headsign || '', shape, stops: st });
  }
  const item = {
    id: r.route_id, n: r.route_short_name, nome: r.route_long_name, desc: r.route_desc || '',
    cor: r.route_color ? '#' + r.route_color : '#1f6feb', tc: r.route_text_color ? '#' + r.route_text_color : '#ffffff',
    tipo: r.route_type
  };
  index.push(item);
  fs.writeFileSync(path.join(OUT, 'l', r.route_id + '.json'), JSON.stringify({ ...item, dirs }));
}
// ---- Complemento: linhas que faltam no GTFS, buscadas na API da SMTR (api.mobilidade.rio) ----
// O GTFS publicado em dados.mobilidade.rio fica desatualizado; a API do app da prefeitura tem linhas novas.
// Números que a rua usa e o sistema ainda não (ex.: o 459 roda como 439 no GPS).
const APELIDOS = { O0439AAA0A: { n: '459', desc: '439' } };
const API = 'https://api.mobilidade.rio/gtfs/';
async function getJSON(u, tent = 3) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { if (i + 1 >= tent) throw e; await new Promise(s => setTimeout(s, 1000 * (i + 1))); }
  }
}
async function todasPaginas(base) {
  const sep = base.includes('?') ? '&' : '?';
  const first = await getJSON(base);
  const out = [...first.results];
  const per = first.results.length || 1, n = Math.ceil(first.count / per);
  const nums = Array.from({ length: Math.max(0, n - 1) }, (_, i) => i + 2);
  for (let i = 0; i < nums.length; i += 10) {
    const rs = await Promise.all(nums.slice(i, i + 10).map(p => getJSON(base + sep + 'page=' + p).then(j => j.results)));
    rs.forEach(r => out.push(...r));
  }
  return out;
}
try {
  console.log('Complementando com a API da SMTR…');
  const gtfsIds = new Set(routes.map(r => r.route_id));
  const apiRoutes = await todasPaginas(API + 'routes/');
  const faltam = apiRoutes.filter(r => !gtfsIds.has(r.route_id));
  if (faltam.length) {
    const apiTrips = await todasPaginas(API + 'trips/');
    const porRota = new Map();
    for (const t of apiTrips) { const id = t.route_id?.route_id; if (id) (porRota.get(id) || porRota.set(id, []).get(id)).push(t); }
    let ok = 0;
    for (let i = 0; i < faltam.length; i += 5) {
      await Promise.all(faltam.slice(i, i + 5).map(async r => {
        const ts = porRota.get(r.route_id) || [];
        const dirs = [];
        for (const d of [0, 1]) {
          const cand = ts.filter(t => t.direction_id === d).sort((a, b) => (b.service_id === 'U_REG') - (a.service_id === 'U_REG'));
          if (!cand.length) continue;
          let st = [], esc = cand[0];
          for (const t of cand.slice(0, 8)) {
            st = (await getJSON(API + 'stop_times/?trip_id=' + t.trip_id)).count ? await todasPaginas(API + 'stop_times/?trip_id=' + t.trip_id) : [];
            if (st.length) { esc = t; break; }
          }
          const sh = esc.shape_id ? await todasPaginas(API + 'shapes/?shape_id=' + encodeURIComponent(esc.shape_id)) : [];
          const raw = sh.sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence).map(p => [p.shape_pt_lat, p.shape_pt_lon]);
          dirs.push({
            d, h: esc.trip_headsign || '',
            shape: simplify(raw, 0.00004).map(([a, c]) => [r5(a), r5(c)]),
            stops: st.sort((a, b) => a.stop_sequence - b.stop_sequence)
              .map(s => [s.stop_id.stop_id, s.stop_id.stop_name, r5(+s.stop_id.stop_lat), r5(+s.stop_id.stop_lon)])
          });
        }
        const item = {
          id: r.route_id, n: r.route_short_name || r.route_id, nome: r.route_long_name || '', desc: r.route_desc || '',
          cor: r.route_color ? '#' + r.route_color : '#1f6feb', tc: r.route_text_color ? '#' + r.route_text_color : '#ffffff',
          tipo: String(r.route_type), fonte: 'api'
        };
        index.push(item);
        fs.writeFileSync(path.join(OUT, 'l', r.route_id + '.json'), JSON.stringify({ ...item, dirs }));
        ok++;
      }));
    }
    console.log(`API: ${ok} linhas a mais (${faltam.map(r => r.route_short_name).join(', ')})`);
  }
} catch (e) {
  console.log('API da SMTR indisponível, seguindo só com o GTFS:', e.message);
}
for (const item of index) {
  const a = APELIDOS[item.id];
  if (!a) continue;
  Object.assign(item, a);
  const f = path.join(OUT, 'l', item.id + '.json');
  if (fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), ...a }));
}

index.sort((a, b) => a.n.localeCompare(b.n, 'pt', { numeric: true }));
fs.writeFileSync(path.join(OUT, 'linhas.json'), JSON.stringify({
  gerado: new Date().toISOString(),
  validade: { inicio: feed.feed_start_date, fim: feed.feed_end_date },
  linhas: index
}));
console.log(`OK: ${index.length} linhas gravadas em ${OUT}`);

// GPS (GTFS-RT) da SMTR: baixa, decodifica o protobuf e guarda por 20 s.
const FEEDS = {
  onibus: 'https://dados.mobilidade.rio/gtfs/realtime/onibus/vehicle-positions',
  brt: 'https://dados.mobilidade.rio/gtfs/realtime/brt/vehicle-positions'
};
let cache = { t: 0, veiculos: null, fonte: 0 };

function rd(b) {
  let p = 0; const r = [];
  const vi = () => { let x = 0, s = 1, c; do { c = b[p++]; x += (c & 127) * s; s *= 128; } while (c & 128); return x; };
  while (p < b.length) {
    const k = vi(), f = Math.floor(k / 8), w = k & 7;
    if (w === 0) r.push([f, vi()]);
    else if (w === 2) { const l = vi(); r.push([f, b.subarray(p, p + l)]); p += l; }
    else if (w === 5) { r.push([f, new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0, true)]); p += 4; }
    else if (w === 1) p += 8;
    else break;
  }
  return r;
}
const dec = new TextDecoder(), E = new Uint8Array();
const g = (m, f) => m.find(x => x[0] === f)?.[1];

function decode(buf) {
  return rd(buf).filter(x => x[0] === 2).map(([, e]) => {
    const v = rd(g(rd(e), 4) || E);
    if (!v.length) return null;
    const t = rd(g(v, 1) || E), pos = rd(g(v, 2) || E), vd = rd(g(v, 8) || E);
    const lat = g(pos, 1), lon = g(pos, 2);
    if (lat == null || lon == null) return null;
    const sp = g(pos, 5);
    return {
      id: dec.decode(g(vd, 1) || E),
      r: dec.decode(g(t, 5) || E),
      d: g(t, 6) ?? null,
      trip: dec.decode(g(t, 1) || E),
      lat: Math.round(lat * 1e5) / 1e5,
      lon: Math.round(lon * 1e5) / 1e5,
      b: g(pos, 3) ?? null,
      v: sp == null ? null : Math.round(sp * 3.6),
      ts: g(v, 5) ?? null
    };
  }).filter(Boolean);
}

export async function load() {
  if (cache.veiculos && Date.now() - cache.t < 20000) return cache;
  try {
    const bufs = await Promise.all(Object.values(FEEDS).map(async u => {
      const r = await fetch(u, { signal: AbortSignal.timeout(7000) });
      if (!r.ok) throw new Error(u + ' HTTP ' + r.status);
      return new Uint8Array(await r.arrayBuffer());
    }));
    cache = { t: Date.now(), veiculos: bufs.flatMap(decode), fonte: Date.now(), erro: null };
  } catch (e) {
    if (!cache.veiculos) throw e;
    cache = { ...cache, t: Date.now(), erro: String(e.message || e) };
  }
  return cache;
}

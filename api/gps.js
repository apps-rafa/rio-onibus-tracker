// Proxy do GPS da SMTR: devolve JSON filtrado por linha.
import { load } from '../lib/gps.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    const c = await load();
    const q = req.query || {};
    res.setHeader('Cache-Control', 's-maxage=20, stale-while-revalidate=40');
    const base = { obtido: c.fonte, desatualizado: !!c.erro };
    if (q.ativas) {
      const cont = {};
      for (const v of c.veiculos) cont[v.r] = (cont[v.r] || 0) + 1;
      return res.status(200).json({ ...base, ativas: cont });
    }
    const ids = new Set(String(q.r || '').split(',').filter(Boolean).slice(0, 20));
    const veiculos = ids.size ? c.veiculos.filter(v => ids.has(v.r)) : [];
    res.status(200).json({ ...base, veiculos });
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ erro: 'Servidor da prefeitura indisponível', detalhe: String(e.message || e) });
  }
}

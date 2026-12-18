// bertomodel: trae velas de 5m de QQQ (Yahoo, no oficial), las congela al cerrar y guarda los trades.
// berto-data/bars.jsonl solo crece; berto-data/ledger.json guarda los trades cerrados y no se reescriben.
const fs = require('fs');
const path = require('path');
const { simulate, nyParts, sessionEnd, RULES, BAR, OPEN } = require('./engine');

const SETTLE = 30; // margen para que Yahoo termine la vela
const LIVE_MAX = 600; // más tarde que esto ya no habría servido de aviso
const CHART_SESSIONS = 25;
const round = (x, n = 2) => (x === null || x === undefined ? null : Number(x.toFixed(n)));

const url = (range) => `https://query1.finance.yahoo.com/v8/finance/chart/QQQ?interval=5m&range=${range}&includePrePost=false`;

// Respuesta de Yahoo → { closed, forming, price }. Fuera nulos, velas sin alinear y fuera de sesión.
function parseYahoo(json, now) {
  const r = json?.chart?.result?.[0];
  const q = r?.indicators?.quote?.[0];
  if (!r || !q) throw new Error('respuesta de Yahoo sin datos');
  const closed = [];
  let forming = null;
  (r.timestamp || []).forEach((t, i) => {
    const [o, h, l, c] = [q.open[i], q.high[i], q.low[i], q.close[i]];
    if ([o, h, l, c].some((x) => typeof x !== 'number')) return;
    const start = Math.floor(t / BAR) * BAR;
    const { date, mins } = nyParts(start);
    if (mins < OPEN || mins >= sessionEnd(date)) return;
    const bar = { t: start, o: round(o, 4), h: round(h, 4), l: round(l, 4), c: round(c, 4) };
    if (start + BAR + SETTLE <= now) { if (t === start) closed.push(bar); }
    else if (!forming || t === start) forming = bar;
    else forming = { t: start, o: forming.o, h: Math.max(forming.h, bar.h), l: Math.min(forming.l, bar.l), c: bar.c };
  });
  return { closed, forming, price: r.meta?.regularMarketPrice ?? null };
}

function createStore(dir) {
  const barsFile = path.join(dir, 'bars.jsonl'), ledgerFile = path.join(dir, 'ledger.json');
  const bars = [];
  if (fs.existsSync(barsFile)) {
    for (const line of fs.readFileSync(barsFile, 'utf8').split('\n')) {
      let b;
      try { b = JSON.parse(line); } catch { continue; } // línea vacía o a medio escribir
      if (!bars.length || b.t > bars[bars.length - 1].t) bars.push(b);
    }
  }
  // Si el ledger está corrupto, mejor fallar que machacar el historial.
  const ledger = fs.existsSync(ledgerFile) ? JSON.parse(fs.readFileSync(ledgerFile, 'utf8')) : { through: 0, trades: [] };
  let result = simulate(bars);

  function add(closed, now) {
    const last = bars.length ? bars[bars.length - 1].t : 0;
    const fresh = closed.filter((b) => b.t > last).map((b) => ({ ...b, live: now - (b.t + BAR) < LIVE_MAX }));
    if (fresh.length) {
      fs.appendFileSync(barsFile, fresh.map((b) => `${JSON.stringify(b)}\n`).join(''));
      bars.push(...fresh);
      result = simulate(bars);
    }
    const through = bars.length ? bars[bars.length - 1].t : 0;
    if (through <= ledger.through) return fresh.length;
    const lastExit = { trend: 0, retro: 0 };
    for (const t of ledger.trades) lastExit[t.group] = Math.max(lastExit[t.group], t.exitT);
    // `>=` en la entrada: se puede salir y volver a entrar en la misma vela.
    const news = result.trades.filter((t) => t.exitT > ledger.through && t.entryT >= lastExit[t.group]);
    ledger.trades.push(...news);
    ledger.through = through;
    fs.writeFileSync(`${ledgerFile}.tmp`, JSON.stringify(ledger));
    fs.renameSync(`${ledgerFile}.tmp`, ledgerFile);
    return fresh.length;
  }

  return { add, ledger, bars, get result() { return result; } };
}

function payload(store, live) {
  const { bars, ledger, result } = store;
  const days = [...new Set(bars.map((b) => b.date))];
  const from = days[Math.max(0, days.length - CHART_SESSIONS)];
  const start = Math.max(0, bars.findIndex((b) => b.date === from));
  const day = days[days.length - 1] ?? null;
  return {
    asOf: live.asOf, error: live.error, price: live.price, forming: live.forming, day, days, rules: RULES,
    // [t, o, h, l, c, e8, e21, e60, e140, macd, señal, cajaH, cajaL, crtH, crtL]
    bars: bars.slice(start).map((b, k) => {
      const x = result.ind[start + k];
      return [b.t, b.o, b.h, b.l, b.c, ...x.e.map((v) => round(v)), round(x.macd, 3), round(x.signal, 3),
        x.box?.h ?? null, x.box?.l ?? null, x.crt?.h ?? null, x.crt?.l ?? null];
    }),
    trades: ledger.trades, open: result.open, state: result.state,
    skipped: result.skipped.filter((s) => s.day === day),
  };
}

function createBerto(dir) {
  const store = createStore(dir);
  const live = { asOf: null, error: null, price: null, forming: null };

  async function refresh() {
    const now = Date.now() / 1000;
    const last = store.bars.length ? store.bars[store.bars.length - 1].t : 0;
    const res = await fetch(url(now - last > 4 * 86400 ? '60d' : '5d'), { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20e3) });
    if (!res.ok) throw new Error(`Yahoo ${res.status}`);
    const { closed, forming, price } = parseYahoo(await res.json(), now);
    store.add(closed, now);
    Object.assign(live, { asOf: Math.round(now), error: null, price, forming });
  }

  // En sesión, cada minuto; fuera, cada 15.
  async function loop() {
    try { await refresh(); } catch (e) { live.error = e.message; console.error('berto:', e.message); }
    const { date, mins, dow } = nyParts(Date.now() / 1000);
    const active = !['Sat', 'Sun'].includes(dow) && mins >= OPEN - 15 && mins <= sessionEnd(date) + 5;
    setTimeout(loop, active ? 60e3 : 15 * 60e3).unref();
  }
  loop();

  return (req, res) => res.set('Cache-Control', 'no-cache').json(payload(store, live));
}

module.exports = { createBerto, createStore, parseYahoo, payload };

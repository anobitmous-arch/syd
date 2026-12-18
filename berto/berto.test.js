const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { simulate, nyParts } = require('./engine');
const { createStore, parseYahoo, payload } = require('./service');

// Días de mercado a partir de 5m; `path(i)` da el cierre de la vela global i.
const openOf = (d) => Date.parse(`${d}T14:30:00Z`) / 1000; // invierno NY
const DAYS = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'];
function make(days, f, perDay = () => 78) {
  const out = []; let i = 0, p = f(0);
  for (const d of days) for (let k = 0; k < perDay(d); k++, i++) {
    const c = f(i); out.push({ t: openOf(d) + k * 300, o: p, h: Math.max(p, c) + 0.2, l: Math.min(p, c) - 0.2, c }); p = c;
  }
  return out;
}
const wave = (i) => 600 + i * 0.03 + 4 * Math.sin(i / 9) + 1.5 * Math.sin(i / 2.3);
const bars = () => make(DAYS, wave);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'berto-'));

test('genera los dos grupos y cada trade cumple sus reglas', () => {
  const b = bars(), r = simulate(b);
  const at = (t) => b.findIndex((x) => x.t === t);
  assert.ok(r.trades.some((t) => t.group === 'trend') && r.trades.some((t) => t.group === 'retro'));
  for (const t of r.trades) {
    const i = at(t.entryT), x = r.ind[i], L = t.side === 'L';
    assert.equal(t.entry, b[i].c);
    assert.equal(nyParts(t.exitT).date, t.day);
    assert.ok(nyParts(t.exitT).mins <= 950);
    if (t.group === 'trend') {
      assert.ok([0, 1, 2].every((k) => (L ? x.e[k] > x.e[k + 1] : x.e[k] < x.e[k + 1])));
      assert.ok(L ? x.macd > x.signal : x.macd < x.signal);
      assert.ok([x.box, x.crt].some((q) => q && (L ? b[i].c > q.h : b[i].c < q.l)));
    } else {
      const p = r.ind[i - 1];
      assert.ok(L ? x.macd > x.signal && p.macd <= p.signal : x.macd < x.signal && p.macd >= p.signal);
      assert.ok(L ? t.stop < t.entry && t.target > t.entry : t.stop > t.entry && t.target < t.entry);
    }
  }
});

test('no hay dos posiciones del mismo grupo a la vez', () => {
  for (const g of ['trend', 'retro']) {
    const ts = simulate(bars()).trades.filter((t) => t.group === g);
    ts.slice(1).forEach((t, i) => assert.ok(t.entryT >= ts[i].exitT));
  }
});

test('no mira al futuro: cortar los datos no cambia los trades ya cerrados', () => {
  const full = simulate(bars()).trades;
  for (const n of [400, 450, 523, 600]) {
    const cut = simulate(bars().slice(0, n)).trades;
    assert.deepEqual(cut, full.slice(0, cut.length));
  }
});

test('el CRT es la hora anterior del mismo día y la primera hora no tiene', () => {
  const b = bars(), r = simulate(b), d = 78 * 5;
  assert.equal(r.ind[d + 11].crt, null);
  assert.equal(r.ind[d].box, null);
  assert.equal(r.ind[d + 1].box.h, b[d].h);
  assert.equal(r.ind[d + 12].crt.h, Math.max(...b.slice(d, d + 12).map((x) => x.h)));
});

test('media sesión: nada abierto al cierre de las 13:00', () => {
  const days = ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  const b = make(days, (i) => 600 + i * 0.3, (d) => (d === '2026-12-24' ? 42 : 78));
  const r = simulate(b);
  assert.equal(r.open.trend, null);
  const last = r.trades.filter((t) => t.day === '2026-12-24');
  assert.ok(last.length && last.every((t) => nyParts(t.exitT).mins <= 770));
});

const yahoo = (list, extra = []) => {
  const a = [...list, ...extra];
  return { chart: { result: [{ timestamp: a.map((x) => x.t), meta: { regularMarketPrice: 1 }, indicators: { quote: [{ open: a.map((x) => x.o), high: a.map((x) => x.h), low: a.map((x) => x.l), close: a.map((x) => x.c) }] } }] } };
};

test('Yahoo: descarta nulos y fuera de sesión, y separa la vela en formación', () => {
  const t = openOf('2026-12-17'), v = { o: 1, h: 2, l: 0.5, c: 1.5 };
  const j = yahoo([{ t: t - 300, ...v }, { t, ...v }, { t: t + 300, o: null, h: null, l: null, c: null }, { t: t + 600, ...v }], [{ t: t + 700, o: 1.7, h: 3, l: 1.7, c: 1.7 }]);
  const r = parseYahoo(j, t + 710);
  assert.deepEqual(r.closed.map((x) => x.t), [t]);
  assert.deepEqual(r.forming, { t: t + 600, o: 1, h: 3, l: 0.5, c: 1.7 });
  assert.throws(() => parseYahoo({ chart: { result: null } }, t));
});

test('vela a vela, con reinicios y correcciones de Yahoo, el historial es el mismo y no cambia', () => {
  const dir = tmp(), b = bars();
  let s = createStore(dir);
  s.add(b.slice(0, 400), b[399].t + 340);
  for (let n = 401; n <= b.length; n++) {
    const before = JSON.stringify(s.ledger.trades);
    if (n % 50 === 0) s = createStore(dir);
    const tampered = b.slice(0, n).map((x, i) => (i < n - 1 ? { ...x, c: x.c + 3, h: x.h + 3 } : x));
    s.add(tampered, b[n - 1].t + 340);
    assert.ok(JSON.stringify(s.ledger.trades).startsWith(before.slice(0, -1)));
  }
  const strip = ({ live, ...t }) => t;
  assert.deepEqual(s.ledger.trades.map(strip), simulate(bars()).trades.map(strip));
  assert.ok(s.ledger.trades.some((t) => t.live) && s.ledger.trades.some((t) => !t.live));
});

test('con Yahoo caído se sirve lo guardado con el error', () => {
  const dir = tmp(), b = bars();
  createStore(dir).add(b, b.at(-1).t + 340);
  const p = payload(createStore(dir), { asOf: null, error: 'Yahoo 500', price: null, forming: null });
  assert.equal(p.error, 'Yahoo 500');
  assert.equal(p.bars.length, b.length);
  assert.ok(p.trades.length);
});

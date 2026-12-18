import {
  createChart, CandlestickSeries, LineSeries, HistogramSeries, createSeriesMarkers, LineStyle, CrosshairMode,
} from '../fabioModel/lightweight-charts.mjs';

const $ = (s) => document.querySelector(s);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const NAME = { trend: 'Tendencia', retro: 'Retroceso' };
const SIDE = { L: 'Largo', S: 'Corto' };
const COLOR = { trend: css('--blue'), retro: css('--orange') };
const num = (x, n = 2) => x.toLocaleString('es-ES', { minimumFractionDigits: n, maximumFractionDigits: n });
const rTxt = (r) => `${r > 0 ? '+' : r < 0 ? '−' : ''}${num(Math.abs(r))}R`;
const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls || '' });

// Se muestra en hora de Madrid; las sesiones las calcula el servidor en hora de Nueva York.
const MAD = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const local = (t) => { const p = Object.fromEntries(MAD.formatToParts(new Date(t * 1000)).map((x) => [x.type, x.value])); return { date: `${p.day}/${p.month}`, hm: `${p.hour}:${p.minute}` }; };
const closeHm = (t) => local(t + 300).hm; // las señales se dan al cierre de la vela

// ───────── Gráfico
const chart = createChart($('#chart'), {
  autoSize: true,
  layout: { background: { color: 'transparent' }, textColor: css('--muted'), fontFamily: css('--mono'), fontSize: 11, panes: { separatorColor: css('--border') } },
  grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
  crosshair: { mode: CrosshairMode.Normal },
  rightPriceScale: { borderColor: css('--border') },
  timeScale: { borderColor: css('--border'), timeVisible: true, rightOffset: 6, tickMarkFormatter: (t, type) => (type <= 2 ? local(t).date : local(t).hm) },
  localization: { timeFormatter: (t) => `${local(t).date} ${local(t).hm}` },
});
const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
const lineS = (color, opts = {}, pane = 0) => chart.addSeries(LineSeries, { color, lineWidth: 1, ...quiet, ...opts }, pane);
const candles = chart.addSeries(CandlestickSeries, { upColor: css('--green'), downColor: css('--red'), borderVisible: false, wickUpColor: css('--green'), wickDownColor: css('--red') });
const emaS = ['--e8', '--e21', '--e60', '--e140'].map((c) => lineS(css(c)));
const boxS = [11, 12].map((k) => [k, lineS(css('--green'), { lineWidth: 2 })]);
const crtS = [13, 14].map((k) => [k, lineS(css('--gray'), { lineStyle: LineStyle.Dashed })]);
const markers = createSeriesMarkers(candles, []);
const histS = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, 1);
const macdS = lineS(css('--blue'), {}, 1), sigS = lineS(css('--orange'), {}, 1);
chart.panes()[0].setStretchFactor(0.78);
chart.panes()[1].setStretchFactor(0.22);

// Un nivel cambia a saltos. La librería pinta cada tramo con el color del punto en que empieza:
// el último punto antes de un cambio va transparente para que no salga una diagonal.
function steps(bars, k) {
  let last = null;
  return bars.map((b, i) => {
    const v = b[k], next = bars[i + 1]?.[k];
    last = v ?? last;
    if (last === null) return { time: b[0] };
    return v === null || (i + 1 < bars.length && next !== v) ? { time: b[0], value: last, color: 'transparent' } : { time: b[0], value: v };
  });
}

let D = null, first = true, posLines = [];
const S = { period: 'day', offset: 0 };

function drawChart() {
  const { bars, forming } = D;
  const cs = bars.map(([time, open, high, low, close]) => ({ time, open, high, low, close }));
  if (forming && (!cs.length || forming.t > cs.at(-1).time)) cs.push({ time: forming.t, open: forming.o, high: forming.h, low: forming.l, close: forming.c });
  candles.setData(cs);
  emaS.forEach((s, i) => s.setData(bars.map((b) => ({ time: b[0], value: b[5 + i] }))));
  for (const [k, s] of [...boxS, ...crtS]) s.setData(steps(bars, k));
  histS.setData(bars.map((b) => ({ time: b[0], value: b[9] - b[10], color: (b[9] >= b[10] ? css('--green') : css('--red')) + '77' })));
  macdS.setData(bars.map((b) => ({ time: b[0], value: b[9] })));
  sigS.setData(bars.map((b) => ({ time: b[0], value: b[10] })));

  const from = bars[0]?.[0] ?? 0, ms = [];
  for (const t of [...D.trades, ...Object.values(D.open).filter(Boolean)]) {
    if (t.entryT < from) continue;
    const L = t.side === 'L', color = COLOR[t.group];
    ms.push({ time: t.entryT, position: L ? 'belowBar' : 'aboveBar', shape: L ? 'arrowUp' : 'arrowDown', color, text: SIDE[t.side] });
    if (t.exitT) ms.push({ time: t.exitT, position: L ? 'aboveBar' : 'belowBar', shape: 'circle', color, text: rTxt(t.r) });
  }
  markers.setMarkers(ms.sort((a, b) => a.time - b.time));

  posLines.forEach((l) => candles.removePriceLine(l));
  posLines = Object.values(D.open).filter(Boolean).flatMap((p) => [['entry', 'entrada', COLOR[p.group]], ['stop', 'stop', css('--red')], ['target', 'objetivo', css('--green')]]
    .filter(([k]) => p[k] !== null)
    .map(([k, title, color]) => candles.createPriceLine({ price: p[k], color, title, lineWidth: 1, lineStyle: LineStyle.Dotted })));
  if (first && cs.length) { first = false; const w = innerWidth < 700 ? 60 : 160; chart.timeScale().setVisibleLogicalRange({ from: cs.length - w, to: cs.length + 4 }); }
}

// ───────── Ahora
const items = (ul, list) => ul.replaceChildren(...list.map(([ok, text]) => el('li', text, ok === null ? '' : ok ? 'ok' : 'no')));
function position(p, what, ul) {
  const dir = p.side === 'L' ? 1 : -1;
  const r = D.price === null ? null : (dir * (D.price - p.entry)) / p.risk;
  what.textContent = `${SIDE[p.side]} abierto desde ${num(p.entry)}${r === null ? '' : ` · ${rTxt(r)}`}`;
  items(ul, [[null, `Entró a las ${closeHm(p.entryT)} por ${p.why}`], [null, `Stop en ${num(p.stop)}`],
    [null, p.target !== null ? `Objetivo en ${num(p.target)}` : 'Sale cuando la EMA 8 cruce la 21 en contra']]);
}
function drawNow() {
  const s = D.state;
  if (!s) return;
  const stamp = local(s.t + 300);
  const inSession = D.forming && D.asOf && Date.now() / 1000 - D.forming.t < 900;
  $('#now-t').textContent = `${inSession ? 'Según la vela cerrada' : 'Mercado cerrado. Última vela'} el ${stamp.date} a las ${stamp.hm}`;

  if (D.open.trend) position(D.open.trend, $('#t-what'), $('#t-list'));
  else {
    $('#t-what').textContent = !s.order ? 'No operar: las EMAs no marcan tendencia' : `Solo ${s.order === 'L' ? 'largos' : 'cortos'}: esperando señal`;
    const L = s.order === 'L', out = L ? s.above : s.below;
    items($('#t-list'), [
      [!!s.order, s.order ? `EMAs en orden ${L ? 'alcista' : 'bajista'}` : 'EMAs mezcladas'],
      [s.order ? s.macd === s.order : null, `MACD ${s.macd === 'L' ? 'alcista' : 'bajista'}`],
      s.order ? [out.length ? null : false, out.length ? `Precio ya fuera de ${out.join(' y ')}: solo vale una ruptura nueva` : 'Sin ruptura a favor'] : [null, 'La ruptura no cuenta sin tendencia'],
    ]);
  }
  if (D.open.retro) position(D.open.retro, $('#r-what'), $('#r-list'));
  else if (s.armed) {
    const a = s.armed;
    $('#r-what').textContent = `Posible ${a.side === 'L' ? 'largo' : 'corto'}: falta el cruce del MACD`;
    items($('#r-list'), [[true, `Barrido del ${a.side === 'L' ? 'mínimo' : 'máximo'} de ${a.why} (${num(a.level)})`], [false, `MACD sin cruzar; quedan ${a.left} velas`]]);
  } else {
    $('#r-what').textContent = 'Esperando un barrido';
    const range = (n, r) => [null, r ? `${n}: ${num(r.l)} a ${num(r.h)}` : `${n}: todavía no hay`];
    items($('#r-list'), [range('Caja', s.box), range('CRT', s.crt)]);
  }

  const sk = $('#skipped');
  sk.replaceChildren();
  if (D.skipped.length) {
    sk.append(el('p', `Rupturas de la última sesión que no eran entrada (${D.skipped.length}):`, 'note'));
    const ul = el('ul', '', 'note');
    ul.style.cssText = 'padding-left:18px;margin-top:2px';
    ul.append(...D.skipped.slice(-6).map((x) => el('li', `${closeHm(x.t)} · ${SIDE[x.side].toLowerCase()} por ${x.why}: ${x.missing}`)));
    sk.append(ul);
  }
}

// ───────── Historial (periodos por fecha de Nueva York)
const iso = (d) => d.toISOString().slice(0, 10);
const es = (d) => `${d.slice(8)}/${d.slice(5, 7)}`;
function range() {
  const days = D.days;
  if (S.period === 'day') { const d = days.at(-1 + S.offset) ?? days[0]; return { from: d, to: d, label: es(d), min: 1 - days.length }; }
  const d = new Date(`${days.at(-1)}T12:00:00Z`), f = new Date(`${days[0]}T12:00:00Z`);
  if (S.period === 'week') {
    const monday = (x) => { const m = new Date(x); m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7)); return m; };
    const a = monday(d), weeks = Math.round((a - monday(f)) / (7 * 864e5));
    a.setUTCDate(a.getUTCDate() + 7 * S.offset);
    const b = new Date(a); b.setUTCDate(b.getUTCDate() + 4);
    return { from: iso(a), to: iso(b), label: `${es(iso(a))} a ${es(iso(b))}`, min: -weeks };
  }
  const a = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + S.offset, 1, 12));
  const b = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 0, 12));
  return { from: iso(a), to: iso(b), label: a.toLocaleDateString('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    min: -((d.getUTCFullYear() - f.getUTCFullYear()) * 12 + d.getUTCMonth() - f.getUTCMonth()) };
}
const stats = (ts) => {
  const rs = ts.map((t) => t.r), total = rs.reduce((a, x) => a + x, 0);
  return { n: rs.length, win: rs.filter((r) => r > 0).length, total, avg: total / rs.length, best: Math.max(...rs), worst: Math.min(...rs) };
};
const rCell = (r) => el('td', rTxt(r), `n ${r > 0 ? 'pos' : r < 0 ? 'neg' : ''}`);

function reading(ts) {
  if (!ts.length) return 'Ningún trade cerrado en este periodo.';
  const all = stats(ts), by = ['trend', 'retro'].map((g) => [g, ts.filter((t) => t.group === g)]).filter(([, x]) => x.length);
  const out = [`${all.n} ${all.n === 1 ? 'trade' : 'trades'}, ${all.win} en positivo, ${rTxt(all.total)} en total.`];
  if (by.length === 2) { const [a, b] = by.map(([g, x]) => [g, stats(x).total]).sort((x, y) => y[1] - x[1]); out.push(`${NAME[a[0]]} ${a[1] < 0 ? 'ha perdido menos' : 'ha ido mejor'} (${rTxt(a[1])}) que ${NAME[b[0]].toLowerCase()} (${rTxt(b[1])}).`); }
  const stops = ts.filter((t) => t.reason === 'stop').length;
  if (stops) out.push(`${stops} de ${all.n} salieron por stop.`);
  if (all.n > 2 && all.total > 0 && all.total - all.best <= 0) out.push('Sin el mejor trade, el periodo no estaría en positivo: saltarse uno cambia el resultado.');
  if (all.n < 20) out.push('Son pocos trades para juzgar la estrategia.');
  return out.join(' ');
}

function drawHistory() {
  if (!D.days.length) return;
  const p = range();
  $('#period').textContent = p.label;
  $('#back').disabled = S.offset <= p.min;
  $('#fwd').disabled = S.offset >= 0;
  document.querySelectorAll('#seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === S.period)));
  const ts = D.trades.filter((t) => t.day >= p.from && t.day <= p.to);

  $('#sum tbody').replaceChildren(...[['trend', ts.filter((t) => t.group === 'trend')], ['retro', ts.filter((t) => t.group === 'retro')], ['', ts]].map(([g, x]) => {
    const tr = document.createElement('tr');
    tr.append(el('td', NAME[g] || 'Total', g), el('td', String(x.length), 'n'));
    if (!x.length) for (let i = 0; i < 5; i++) tr.append(el('td', '—', 'n'));
    else { const s = stats(x); tr.append(el('td', `${Math.round((100 * s.win) / s.n)} %`, 'n'), ...[s.total, s.avg, s.best, s.worst].map(rCell)); }
    return tr;
  }));
  $('#reading').textContent = reading(ts);
  $('#list').hidden = !ts.length;
  $('#list tbody').replaceChildren(...[...ts].sort((a, b) => b.entryT - a.entryT).map((t) => {
    const tr = document.createElement('tr');
    tr.append(el('td', `${local(t.entryT).date} ${closeHm(t.entryT)}`), el('td', NAME[t.group], t.group), el('td', SIDE[t.side]), rCell(t.r), el('td', t.why),
      el('td', num(t.entry), 'n'), el('td', num(t.stop), 'n'), el('td', closeHm(t.exitT)), el('td', num(t.exit), 'n'), el('td', t.reason), el('td', t.live ? 'En vivo' : 'Reconstruido'));
    tr.tabIndex = 0;
    tr.onclick = () => show(t);
    tr.onkeydown = (e) => { if (e.key === 'Enter') show(t); };
    return tr;
  }));
}
function show(t) {
  const i = D.bars.findIndex((b) => b[0] === t.entryT), j = D.bars.findIndex((b) => b[0] === t.exitT);
  if (i < 0) return; // más antiguo que lo que enseña el gráfico
  chart.timeScale().setVisibleLogicalRange({ from: i - 25, to: j + 25 });
  $('.chart-wrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ───────── Arranque
function setStatus(kind, text) { const s = $('#status'); s.dataset.kind = kind; s.textContent = text; }
async function load() {
  try {
    const res = await fetch('data');
    if (!res.ok) throw new Error(res.status);
    D = await res.json();
    if (D.price !== null) $('#price').textContent = `QQQ ${num(D.price)}`;
    drawChart(); drawNow(); drawHistory();
    const at = D.asOf && new Date(D.asOf * 1000).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
    if (D.error) setStatus('error', `Sin datos nuevos${at ? ` desde las ${at}` : ''}`);
    else setStatus('live', `Actualizado a las ${at}`);
  } catch (e) { console.error(e); setStatus('error', 'Sin conexión con el servidor'); }
}
$('#seg').onclick = (e) => { if (e.target.dataset.p) { S.period = e.target.dataset.p; S.offset = 0; if (D) drawHistory(); } };
$('#back').onclick = () => { S.offset--; drawHistory(); };
$('#fwd').onclick = () => { S.offset++; drawHistory(); };
load();
setInterval(load, 30e3);

import {
  calcSMA, calcEMA, calcBollinger, calcVWAP, calcRSI, calcMACD, calcATR, evaluateSignals
} from './indicators.js';
import { parseNaturalLanguageRule, runBacktest } from './backtest.js';

const WATCHLIST = [
  { symbol: 'AAPL',     name: 'Apple Inc.',      base: 238.4,  vol: 0.013, dec: 2 },
  { symbol: 'NVDA',     name: 'NVIDIA Corp.',    base: 142.8,  vol: 0.024, dec: 2 },
  { symbol: 'MSFT',     name: 'Microsoft Corp.', base: 446.2,  vol: 0.012, dec: 2 },
  { symbol: 'TSLA',     name: 'Tesla Inc.',      base: 382.5,  vol: 0.031, dec: 2 },
  { symbol: 'SPY',      name: 'S&P 500 ETF',     base: 604.1,  vol: 0.008, dec: 2 },
  { symbol: 'BTC-USD',  name: 'Bitcoin USD',     base: 98450,  vol: 0.026, dec: 2 },
  { symbol: 'ETH-USD',  name: 'Ethereum USD',    base: 3820,   vol: 0.030, dec: 2 },
  { symbol: 'EURUSD=X', name: 'EUR / USD',       base: 1.0542, vol: 0.004, dec: 4 },
];

const TIMEFRAMES = [
  { id: '1m',  sec: 60,      scale: 0.14, bars: 200 },
  { id: '5m',  sec: 300,     scale: 0.24, bars: 200 },
  { id: '15m', sec: 900,     scale: 0.36, bars: 200 },
  { id: '1H',  sec: 3600,    scale: 0.55, bars: 200 },
  { id: '4H',  sec: 14400,   scale: 0.80, bars: 200 },
  { id: '1D',  sec: 86400,   scale: 1.00, bars: 252 },
  { id: '1W',  sec: 604800,  scale: 1.75, bars: 260 },
  { id: '1M',  sec: 2629800, scale: 2.60, bars: 120 },
  { id: '10Y', sec: 604800,  scale: 1.75, bars: 520 },
  { id: '20Y', sec: 2629800, scale: 2.60, bars: 240 },
  { id: '50Y', sec: 2629800, scale: 2.80, bars: 600 },
];

const state = {
  symbol: 'AAPL',
  timeframe: '1D',
  chartType: 'candles',
  source: 'loading',
  candles: [],
  prevClose: 0,
  computed: {},
  indicators: {
    sma:  { enabled: true,  period: 20 },
    ema:  { enabled: true,  period: 50 },
    bb:   { enabled: false, period: 20, mult: 2 },
    vwap: { enabled: false },
    vol:  { enabled: true },
    rsi:  { enabled: true,  period: 14 },
    macd: { enabled: true },
  },
  view: { visibleCount: 95, rightOffset: 5, endIndex: 100 },
  hover: { active: false, x: 0, y: 0, idx: -1 },
  drag: { active: false, startX: 0, startEndIndex: 0 },
  tool: 'crosshair',
  drawings: {},
  pendingTrend: null,
  orderSide: 'buy',
  quotes: {},
  account: { cash: 100000, positions: {}, orders: [] },
  backtest: { symbol: null, timeframe: null, result: null },
};

function decimalsFor(sym) {
  const found = WATCHLIST.find(x => x.symbol === sym);
  if (found) return found.dec;
  return sym.includes('=X') ? 4 : 2;
}

function fmtPrice(v, sym = state.symbol) {
  if (v == null || Number.isNaN(v)) return '--';
  const d = decimalsFor(sym);
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

function fmtVol(v) {
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
}

const INTERVAL_META = {
  '1d':  { label: 'Daily',   sec: 86400,   scale: 1.00 },
  '1wk': { label: 'Weekly',  sec: 604800,  scale: 1.75 },
  '1mo': { label: 'Monthly', sec: 2629800, scale: 2.65 },
  '60m': { label: '1H',      sec: 3600,    scale: 0.55 },
  '15m': { label: '15m',     sec: 900,     scale: 0.36 },
};
const PERIOD_DAYS = { '5D': 5, '1M': 30, '1Y': 365, '2Y': 730, '5Y': 1826, '10Y': 3652, '20Y': 7305, '50Y': 18262 };

function fmtTime(sec, tfId) {
  const d = new Date(sec * 1000);
  if (tfId === '50Y' || tfId === '20Y' || String(tfId).includes('50Y') || String(tfId).includes('20Y')) {
    return String(d.getFullYear());
  }
  if (tfId === '10Y' || tfId === '1M' || tfId === '1W' || String(tfId).includes('10Y') || String(tfId).includes('5Y') || String(tfId).includes('2Y')) {
    return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
  }
  if (tfId === '1D' || String(tfId).includes('Daily') || String(tfId).includes('Weekly') || String(tfId).includes('Monthly')) {
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function generateFallbackCandles(symbol, tfId, customOpts = null) {
  const inst = WATCHLIST.find(x => x.symbol === symbol) || { base: 150, vol: 0.018 };
  const tf = TIMEFRAMES.find(x => x.id === tfId) || TIMEFRAMES[5];
  let sec = tf.sec;
  let scale = tf.scale;
  let count = tf.bars || 200;
  let isLong = tfId === '10Y' || tfId === '20Y' || tfId === '50Y' || tfId === '1M';
  let years = tfId === '50Y' ? 50 : tfId === '20Y' ? 20 : tfId === '10Y' ? 10 : 1;

  if (customOpts?.interval && customOpts?.period) {
    const meta = INTERVAL_META[customOpts.interval] || INTERVAL_META['1d'];
    sec = meta.sec;
    scale = meta.scale;
    const days = PERIOD_DAYS[customOpts.period] || 365;
    const barsPerDay = customOpts.interval === '1d' ? (252 / 365) : customOpts.interval === '1wk' ? (52 / 365) : customOpts.interval === '1mo' ? (12 / 365) : (86400 / sec);
    count = Math.max(30, Math.min(2600, Math.round(days * barsPerDay)));
    years = days / 365;
    isLong = years >= 2;
  }

  let seed = 0;
  for (const ch of symbol + tfId) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rng = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 4294967296; };

  const now = Math.floor(Date.now() / 1000);
  let price = isLong ? inst.base * (years >= 40 ? 0.04 : years >= 15 ? 0.15 : years >= 5 ? 0.35 : 0.65) : inst.base * 0.94;
  const stepVol = inst.vol * scale;
  const drift = isLong ? (0.002 + Math.min(0.005, years * 0.0001)) : 0;
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = price;
    const ret = drift + (rng() + rng() - 1) * stepVol * 1.3;
    const c = Math.max(inst.base * 0.005, o * (1 + ret));
    const h = Math.max(o, c) * (1 + rng() * stepVol * 0.5);
    const l = Math.min(o, c) * (1 - rng() * stepVol * 0.5);
    out.push({ t: now - (count - i) * sec, o, h, l, c, v: Math.round((1e6 + rng() * 8e6)) });
    price = c;
  }
  const ratio = inst.base / out[out.length - 1].c;
  for (const bar of out) { bar.o *= ratio; bar.h *= ratio; bar.l *= ratio; bar.c *= ratio; }
  return out;
}

async function loadMarketData(symbol, tf, customOpts = null) {
  state.symbol = symbol.toUpperCase();
  const displayTf = customOpts?.interval && customOpts?.period
    ? `${INTERVAL_META[customOpts.interval]?.label || customOpts.interval} (${customOpts.period})`
    : tf;
  state.timeframe = displayTf;
  document.getElementById('tickerInput').value = state.symbol;
  const badge = document.getElementById('dataSourceBadge');
  badge.textContent = `Loading ${state.symbol} (${displayTf}) from Yahoo Finance...`;

  const apiUrl = customOpts?.interval && customOpts?.period
    ? `/api/chart?symbol=${encodeURIComponent(state.symbol)}&interval=${encodeURIComponent(customOpts.interval)}&period=${encodeURIComponent(customOpts.period)}`
    : `/api/chart?symbol=${encodeURIComponent(state.symbol)}&tf=${encodeURIComponent(tf)}`;

  try {
    const resp = await fetch(apiUrl);
    const data = await resp.json();
    if (!resp.ok || !data.candles || data.candles.length < 5) {
      throw new Error(data.error || 'Insufficient data');
    }
    state.candles = data.candles;
    state.prevClose = data.previousClose || data.candles[data.candles.length - 2]?.c || data.candles[0].o;
    state.source = 'yahoo';
    badge.textContent = `Live Yahoo Finance · ${data.exchange || 'Market'} · ${displayTf} · ${data.candles.length} bars`;
  } catch (err) {
    state.candles = generateFallbackCandles(state.symbol, displayTf, customOpts);
    state.prevClose = state.candles[state.candles.length - 2]?.c || state.candles[0].o;
    state.source = 'simulated';
    badge.textContent = `Offline Fallback Model (${err.message}) · ${displayTf} · ${state.candles.length} bars`;
  }

  const last = state.candles[state.candles.length - 1];
  state.quotes[state.symbol] = { price: last.c, prevClose: state.prevClose };
  document.getElementById('limitPriceInput').value = last.c.toFixed(decimalsFor(state.symbol));

  recomputeIndicators();
  const isMultiYear = Boolean(customOpts?.period) || tf === '10Y' || tf === '20Y' || tf === '50Y' || tf === '1M';
  state.view.visibleCount = isMultiYear ? state.candles.length : Math.min(95, state.candles.length);
  state.view.endIndex = state.candles.length - 1 + state.view.rightOffset;

  renderTimeframeBar();
  updateHeader();
  renderWatchlist();
  renderSignals();
  renderAccount();
  drawChart();
}

function recomputeIndicators() {
  const c = state.candles;
  state.computed = {
    sma:  calcSMA(c, state.indicators.sma.period),
    ema:  calcEMA(c.map(x => x.c), state.indicators.ema.period),
    bb:   calcBollinger(c, state.indicators.bb.period, state.indicators.bb.mult),
    vwap: calcVWAP(c),
    rsi:  calcRSI(c, state.indicators.rsi.period),
    macd: calcMACD(c, 12, 26, 9),
  };
}

// =========================================================================
// CANVAS CHART ENGINE
// =========================================================================
const canvas = document.getElementById('mainCanvas');
const ctx = canvas.getContext('2d');
const wrapper = document.getElementById('chartWrapper');
let layout = { width: 800, height: 500, rightAxisW: 74, bottomAxisH: 26, mainRect: null, rsiRect: null, macdRect: null, startIdx: 0, endIdx: 0, slotW: 8, minP: 0, maxP: 100 };

function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const g = k => cs.getPropertyValue(k).trim();
  return {
    bg: g('--bg'), border: g('--border'), fg: g('--fg'), muted: g('--muted'),
    primary: g('--primary'), up: g('--up'), down: g('--down'),
    sma: g('--sma'), ema: g('--ema'), bb: g('--bb'), vwap: g('--vwap'), rsi: g('--rsi')
  };
}

function indexToX(idx) { return layout.mainRect.x + (idx - layout.startIdx + 0.5) * layout.slotW; }
function xToIndex(x) { return Math.floor((x - layout.mainRect.x) / layout.slotW) + layout.startIdx; }
function priceToY(p, r, minP, maxP) { return r.y + 14 + (1 - (p - minP) / ((maxP - minP) || 1)) * (r.h - 28); }
function yToPrice(y, r, minP, maxP) { return maxP - ((y - r.y - 14) / (r.h - 28)) * ((maxP - minP) || 1); }

function drawLine(arr, pane, minP, maxP, color, width = 1.5, dash = []) {
  const first = Math.max(0, layout.startIdx);
  const last = Math.min(arr.length - 1, Math.ceil(layout.endIndex));
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
  ctx.beginPath();
  let started = false;
  for (let i = first; i <= last; i++) {
    if (arr[i] == null) { started = false; continue; }
    const x = indexToX(i), y = priceToY(arr[i], pane, minP, maxP);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawChart() {
  const candles = state.candles;
  if (!candles.length) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = wrapper.getBoundingClientRect();
  const w = Math.max(300, Math.floor(rect.width));
  const h = Math.max(360, Math.floor(rect.height));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const C = themeColors();
  const plotW = w - 74;
  const availH = h - 26;
  const subCount = (state.indicators.rsi.enabled ? 1 : 0) + (state.indicators.macd.enabled ? 1 : 0);
  const subH = subCount ? Math.max(78, Math.min(110, Math.floor(availH * 0.21))) : 0;
  const mainH = availH - subCount * subH;

  let yCursor = 0;
  layout.mainRect = { x: 0, y: yCursor, w: plotW, h: mainH }; yCursor += mainH;
  layout.rsiRect = state.indicators.rsi.enabled ? { x: 0, y: yCursor, w: plotW, h: subH } : null;
  if (layout.rsiRect) yCursor += subH;
  layout.macdRect = state.indicators.macd.enabled ? { x: 0, y: yCursor, w: plotW, h: subH } : null;
  layout.width = w; layout.height = h;

  const vis = Math.max(20, Math.min(candles.length, state.view.visibleCount));
  state.view.visibleCount = vis;
  state.view.endIndex = Math.max(Math.min(candles.length - 1, Math.floor(vis * 0.4)), Math.min(candles.length - 1 + state.view.rightOffset, state.view.endIndex));
  layout.startIdx = Math.floor(state.view.endIndex - vis + 1);
  layout.endIndex = state.view.endIndex;
  layout.slotW = plotW / vis;

  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, h);

  const first = Math.max(0, layout.startIdx);
  const last = Math.min(candles.length - 1, Math.ceil(layout.endIndex));
  let minP = Infinity, maxP = -Infinity, maxV = 0;
  for (let i = first; i <= last; i++) {
    if (candles[i].l < minP) minP = candles[i].l;
    if (candles[i].h > maxP) maxP = candles[i].h;
    if (candles[i].v > maxV) maxV = candles[i].v;
  }
  const pad = (maxP - minP) * 0.06 || 1;
  minP -= pad; maxP += pad;
  layout.minP = minP; layout.maxP = maxP;

  // Grid & Axes
  function gridH(pane, pMin, pMax, steps, fmt) {
    ctx.save(); ctx.font = '12px ui-monospace, monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let s = 0; s <= steps; s++) {
      const val = pMin + ((pMax - pMin) * s) / steps;
      const yy = priceToY(val, pane, pMin, pMax);
      ctx.strokeStyle = C.border; ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.moveTo(0, Math.round(yy) + 0.5); ctx.lineTo(plotW, Math.round(yy) + 0.5); ctx.stroke();
      ctx.globalAlpha = 1; ctx.fillStyle = C.muted;
      ctx.fillText(fmt(val), plotW + 6, yy);
    }
    ctx.restore();
  }
  gridH(layout.mainRect, minP, maxP, 5, v => fmtPrice(v));

  const tStep = Math.max(4, Math.floor(vis / 7));
  ctx.save(); ctx.font = '12px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let i = first; i <= last; i += tStep) {
    const x = indexToX(i);
    ctx.strokeStyle = C.border; ctx.globalAlpha = 0.4;
    ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, h - 26); ctx.stroke();
    ctx.globalAlpha = 1; ctx.fillStyle = C.muted;
    ctx.fillText(fmtTime(candles[i].t, state.timeframe), x, h - 13);
  }
  ctx.restore();

  // Main Pane Content
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, plotW, mainH); ctx.clip();

  if (state.indicators.vol.enabled && maxV > 0) {
    const bw = Math.max(1, layout.slotW * 0.65);
    for (let i = first; i <= last; i++) {
      const vh = (candles[i].v / maxV) * (mainH * 0.2);
      ctx.fillStyle = candles[i].c >= candles[i].o ? C.up : C.down;
      ctx.globalAlpha = 0.22;
      ctx.fillRect(indexToX(i) - bw / 2, mainH - vh, bw, vh);
    }
    ctx.globalAlpha = 1;
  }

  if (state.indicators.bb.enabled) {
    drawLine(state.computed.bb.upper, layout.mainRect, minP, maxP, C.bb, 1.1, [3, 3]);
    drawLine(state.computed.bb.mid,   layout.mainRect, minP, maxP, C.bb, 1.1);
    drawLine(state.computed.bb.lower, layout.mainRect, minP, maxP, C.bb, 1.1, [3, 3]);
  }

  if (state.chartType === 'candles' || state.chartType === 'hollow') {
    const bw = Math.max(2, Math.min(18, layout.slotW * 0.68));
    for (let i = first; i <= last; i++) {
      const c = candles[i], x = indexToX(i);
      const yO = priceToY(c.o, layout.mainRect, minP, maxP);
      const yC = priceToY(c.c, layout.mainRect, minP, maxP);
      const yH = priceToY(c.h, layout.mainRect, minP, maxP);
      const yL = priceToY(c.l, layout.mainRect, minP, maxP);
      const isUp = c.c >= c.o;
      const col = isUp ? C.up : C.down;
      ctx.strokeStyle = col; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x, yH); ctx.lineTo(x, yL); ctx.stroke();
      const top = Math.min(yO, yC), bh = Math.max(1.5, Math.abs(yC - yO));
      if (state.chartType === 'hollow' && isUp) {
        ctx.fillStyle = C.bg; ctx.fillRect(x - bw / 2, top, bw, bh); ctx.strokeRect(x - bw / 2, top, bw, bh);
      } else {
        ctx.fillStyle = col; ctx.fillRect(x - bw / 2, top, bw, bh);
      }
    }
  } else {
    ctx.beginPath();
    for (let i = first; i <= last; i++) {
      const x = indexToX(i), y = priceToY(candles[i].c, layout.mainRect, minP, maxP);
      if (i === first) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = C.primary; ctx.lineWidth = 2; ctx.stroke();
    if (state.chartType === 'area') {
      ctx.lineTo(indexToX(last), mainH); ctx.lineTo(indexToX(first), mainH); ctx.closePath();
      ctx.globalAlpha = 0.16; ctx.fillStyle = C.primary; ctx.fill(); ctx.globalAlpha = 1;
    }
  }

  if (state.indicators.sma.enabled)  drawLine(state.computed.sma,  layout.mainRect, minP, maxP, C.sma, 1.6);
  if (state.indicators.ema.enabled)  drawLine(state.computed.ema,  layout.mainRect, minP, maxP, C.ema, 1.6);
  if (state.indicators.vwap.enabled) drawLine(state.computed.vwap, layout.mainRect, minP, maxP, C.vwap, 1.5, [5, 3]);

  // Drawings
  const drawings = state.drawings[`${state.symbol}_${state.timeframe}`] || [];
  ctx.strokeStyle = C.primary; ctx.lineWidth = 1.5;
  for (const d of drawings) {
    if (d.type === 'hline') {
      const yy = priceToY(d.price, layout.mainRect, minP, maxP);
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
    } else if (d.type === 'trendline') {
      ctx.beginPath();
      ctx.moveTo(indexToX(d.i1), priceToY(d.p1, layout.mainRect, minP, maxP));
      ctx.lineTo(indexToX(d.i2), priceToY(d.p2, layout.mainRect, minP, maxP));
      ctx.stroke();
    }
  }
  // Backtest Buy / Sell Trade Markers on Chart
  if (
    state.backtest.result &&
    state.backtest.symbol === state.symbol &&
    state.backtest.timeframe === state.timeframe
  ) {
    for (const tr of state.backtest.result.trades) {
      if (tr.entryIdx >= first && tr.entryIdx <= last) {
        const bx = indexToX(tr.entryIdx);
        const by = priceToY(candles[tr.entryIdx].l, layout.mainRect, minP, maxP) + 12;
        ctx.fillStyle = C.up;
        ctx.beginPath();
        ctx.moveTo(bx, by - 7);
        ctx.lineTo(bx - 5, by + 3);
        ctx.lineTo(bx + 5, by + 3);
        ctx.closePath();
        ctx.fill();
      }
      if (tr.exitIdx >= first && tr.exitIdx <= last) {
        const sx = indexToX(tr.exitIdx);
        const sy = priceToY(candles[tr.exitIdx].h, layout.mainRect, minP, maxP) - 12;
        ctx.fillStyle = C.down;
        ctx.beginPath();
        ctx.moveTo(sx, sy + 7);
        ctx.lineTo(sx - 5, sy - 3);
        ctx.lineTo(sx + 5, sy - 3);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  ctx.restore();

  // RSI Pane
  if (layout.rsiRect) {
    const r = layout.rsiRect;
    ctx.strokeStyle = C.border; ctx.beginPath(); ctx.moveTo(0, r.y + 0.5); ctx.lineTo(w, r.y + 0.5); ctx.stroke();
    gridH(r, 0, 100, 2, v => Math.round(v));
    ctx.save(); ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
    drawLine(state.computed.rsi, r, 0, 100, C.rsi, 1.5);
    ctx.restore();
    ctx.fillStyle = C.rsi; ctx.font = 'bold 12px ui-monospace, monospace';
    ctx.fillText(`RSI(${state.indicators.rsi.period})`, 8, r.y + 14);
  }

  // MACD Pane
  if (layout.macdRect) {
    const r = layout.macdRect;
    ctx.strokeStyle = C.border; ctx.beginPath(); ctx.moveTo(0, r.y + 0.5); ctx.lineTo(w, r.y + 0.5); ctx.stroke();
    const { macd, signal, hist } = state.computed.macd;
    let mMax = 0.01;
    for (let i = first; i <= last; i++) {
      [macd[i], signal[i], hist[i]].forEach(v => { if (v != null) mMax = Math.max(mMax, Math.abs(v)); });
    }
    mMax *= 1.15;
    gridH(r, -mMax, mMax, 2, v => v.toFixed(2));
    const y0 = priceToY(0, r, -mMax, mMax);
    ctx.save(); ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
    const bw = Math.max(1.5, layout.slotW * 0.55);
    for (let i = first; i <= last; i++) {
      if (hist[i] == null) continue;
      const yh = priceToY(hist[i], r, -mMax, mMax);
      ctx.fillStyle = hist[i] >= 0 ? C.up : C.down; ctx.globalAlpha = 0.55;
      ctx.fillRect(indexToX(i) - bw / 2, Math.min(y0, yh), bw, Math.max(1, Math.abs(yh - y0)));
    }
    ctx.globalAlpha = 1;
    drawLine(macd, r, -mMax, mMax, C.ema, 1.4);
    drawLine(signal, r, -mMax, mMax, C.sma, 1.3);
    ctx.restore();
    ctx.fillStyle = C.ema; ctx.font = 'bold 12px ui-monospace, monospace';
    ctx.fillText('MACD(12,26,9)', 8, r.y + 14);
  }

  // Crosshair
  if (state.hover.active && state.hover.x < plotW && state.hover.y < h - 26) {
    const idx = Math.max(0, Math.min(candles.length - 1, xToIndex(state.hover.x)));
    state.hover.idx = idx;
    const cx = indexToX(idx);
    ctx.save(); ctx.strokeStyle = C.muted; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h - 26); ctx.moveTo(0, state.hover.y); ctx.lineTo(plotW, state.hover.y); ctx.stroke();
    ctx.restore();
  }

  updateHud(state.hover.active && state.hover.idx >= 0 ? state.hover.idx : candles.length - 1);
}

function updateHud(idx) {
  const c = state.candles[idx];
  if (!c) return;
  document.getElementById('hudSymbol').textContent = `${state.symbol} · ${state.timeframe}`;
  document.getElementById('hudO').textContent = fmtPrice(c.o);
  document.getElementById('hudH').textContent = fmtPrice(c.h);
  document.getElementById('hudL').textContent = fmtPrice(c.l);
  const cEl = document.getElementById('hudC');
  cEl.textContent = fmtPrice(c.c);
  cEl.className = c.c >= c.o ? 'up' : 'down';
  document.getElementById('hudV').textContent = fmtVol(c.v);
}

function updateHeader() {
  const last = state.candles[state.candles.length - 1];
  if (!last) return;
  const diff = last.c - state.prevClose;
  const pct = state.prevClose ? (diff / state.prevClose) * 100 : 0;
  document.getElementById('headerPrice').textContent = fmtPrice(last.c);
  const chg = document.getElementById('headerChange');
  chg.textContent = `${diff >= 0 ? '+' : ''}${fmtPrice(diff)} (${diff >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
  chg.className = `mono badge ${diff >= 0 ? 'up' : 'down'}`;
}

function renderTimeframeBar() {
  const bar = document.getElementById('timeframeBar');
  bar.innerHTML = TIMEFRAMES.map(tf =>
    `<button type="button" data-tf="${tf.id}" class="${tf.id === state.timeframe ? 'active' : ''}">${tf.id}</button>`
  ).join('');
  bar.querySelectorAll('button').forEach(b => b.addEventListener('click', () => loadMarketData(state.symbol, b.dataset.tf)));
}

function renderWatchlist() {
  const el = document.getElementById('watchlistRows');
  el.innerHTML = WATCHLIST.map(w => `
    <button type="button" data-sym="${w.symbol}" class="wl-row ${w.symbol === state.symbol ? 'active' : ''}">
      <div><div class="mono bold">${w.symbol}</div><div class="muted">${w.name}</div></div>
      <div class="mono bold">${state.quotes[w.symbol] ? fmtPrice(state.quotes[w.symbol].price, w.symbol) : fmtPrice(w.base, w.symbol)}</div>
    </button>`).join('');
  el.querySelectorAll('.wl-row').forEach(b => b.addEventListener('click', () => loadMarketData(b.dataset.sym, state.timeframe)));
}

function renderSignals() {
  const res = evaluateSignals(state.candles, state.computed, {
    sma: state.indicators.sma.period, ema: state.indicators.ema.period, rsi: state.indicators.rsi.period
  });
  document.getElementById('sigTimeframeBadge').textContent = `${state.symbol} · ${state.timeframe}`;
  const banner = document.getElementById('sigOverallBadge');
  banner.textContent = res.overall;
  banner.className = `signal-banner ${res.overall.includes('BUY') ? 'up' : res.overall.includes('SELL') ? 'down' : 'muted'}`;
  document.getElementById('sigBuyCount').textContent = res.buys;
  document.getElementById('sigSellCount').textContent = res.sells;
  document.getElementById('sigNeutralCount').textContent = res.neutrals;

  document.getElementById('sigBreakdown').innerHTML = res.checks.map(c => `
    <div class="breakdown-row">
      <span>${c.name}</span>
      <span class="mono">
        <span class="muted">${c.val != null ? Number(c.val).toFixed(2) : '--'}</span>
        <strong class="${c.sig === 'Buy' ? 'up' : c.sig === 'Sell' ? 'down' : 'muted'}" style="margin-left:10px">${c.sig}</strong>
      </span>
    </div>`).join('');

  const last = state.candles[state.candles.length - 1];
  const high = Math.max(...state.candles.map(x => x.h));
  const low = Math.min(...state.candles.map(x => x.l));
  const atr = calcATR(state.candles, 14);
  document.getElementById('keyStatsGrid').innerHTML = [
    ['Open', fmtPrice(last.o)], ['Volume', fmtVol(last.v)],
    ['Range High', fmtPrice(high)], ['Range Low', fmtPrice(low)],
    ['ATR (14)', fmtPrice(atr)], ['Bars', state.candles.length]
  ].map(([k, v]) => `<div><div class="muted">${k}</div><div class="bold">${v}</div></div>`).join('');
}

function renderAccount() {
  const curPrice = state.candles[state.candles.length - 1]?.c || 0;
  let marketVal = 0, unrealized = 0;
  const entries = Object.entries(state.account.positions).filter(([, p]) => p.qty !== 0);
  for (const [sym, p] of entries) {
    const px = state.quotes[sym]?.price || p.avgPrice;
    marketVal += p.qty * px;
    unrealized += (px - p.avgPrice) * p.qty;
  }
  const equity = state.account.cash + marketVal;
  document.getElementById('accCash').textContent = '$' + state.account.cash.toFixed(2);
  document.getElementById('accEquity').textContent = '$' + equity.toFixed(2);
  const pnlEl = document.getElementById('accPnl');
  pnlEl.textContent = `${unrealized >= 0 ? '+' : ''}$${unrealized.toFixed(2)}`;
  pnlEl.className = `mono bold ${unrealized >= 0 ? 'up' : 'down'}`;

  const qty = parseFloat(document.getElementById('orderQty').value) || 0;
  const oType = document.getElementById('orderType').value;
  const px = oType === 'limit' ? (parseFloat(document.getElementById('limitPriceInput').value) || curPrice) : curPrice;
  document.getElementById('estOrderVal').textContent = '$' + (qty * px).toFixed(2);
  const btn = document.getElementById('placeOrderBtn');
  btn.textContent = `${state.orderSide === 'buy' ? 'Buy' : 'Sell'} ${state.symbol}`;
  btn.style.background = state.orderSide === 'buy' ? 'var(--up)' : 'var(--down)';

  document.getElementById('posCount').textContent = entries.length;
  document.getElementById('positionsList').innerHTML = entries.length
    ? entries.map(([sym, p]) => `<div class="card-box row-between mono"><span>${sym} ${p.qty > 0 ? 'LONG' : 'SHORT'} ${Math.abs(p.qty)}</span><span>@ ${fmtPrice(p.avgPrice, sym)}</span></div>`).join('')
    : '<div class="muted">No open positions.</div>';

  document.getElementById('ordersList').innerHTML = state.account.orders.slice(0, 6).map(o =>
    `<div class="card-box row-between mono"><span class="${o.side === 'buy' ? 'up' : 'down'}">${o.side.toUpperCase()} ${o.qty} ${o.symbol}</span><span>@ ${fmtPrice(o.price, o.symbol)}</span></div>`
  ).join('') || '<div class="muted">No orders yet.</div>';
}

// Wire Events
document.getElementById('tickerForm').addEventListener('submit', e => {
  e.preventDefault();
  const val = document.getElementById('tickerInput').value.trim().toUpperCase();
  if (val) loadMarketData(val, state.timeframe);
});
document.getElementById('chartTypeSelect').addEventListener('change', e => { state.chartType = e.target.value; drawChart(); });
document.getElementById('indicatorsBtn').addEventListener('click', () => document.getElementById('indicatorsModal').classList.remove('hidden'));
document.getElementById('closeIndicatorsBtn').addEventListener('click', () => document.getElementById('indicatorsModal').classList.add('hidden'));
document.getElementById('themeToggleBtn').addEventListener('click', () => { document.documentElement.classList.toggle('light'); drawChart(); });

[['ind-sma', 'sma'], ['ind-ema', 'ema'], ['ind-bb', 'bb'], ['ind-vwap', 'vwap'], ['ind-vol', 'vol'], ['ind-rsi', 'rsi'], ['ind-macd', 'macd']].forEach(([id, key]) => {
  document.getElementById(id).addEventListener('change', e => {
    state.indicators[key].enabled = e.target.checked;
    document.getElementById('indicatorCountBadge').textContent = Object.values(state.indicators).filter(x => x.enabled).length;
    recomputeIndicators(); renderSignals(); drawChart();
  });
});
document.getElementById('param-sma').addEventListener('change', e => { state.indicators.sma.period = parseInt(e.target.value) || 20; recomputeIndicators(); renderSignals(); drawChart(); });
document.getElementById('param-ema').addEventListener('change', e => { state.indicators.ema.period = parseInt(e.target.value) || 50; recomputeIndicators(); renderSignals(); drawChart(); });
document.getElementById('param-rsi').addEventListener('change', e => { state.indicators.rsi.period = parseInt(e.target.value) || 14; recomputeIndicators(); renderSignals(); drawChart(); });
document.getElementById('param-bb-period').addEventListener('change', e => { state.indicators.bb.period = parseInt(e.target.value) || 20; recomputeIndicators(); renderSignals(); drawChart(); });
document.getElementById('param-bb-mult').addEventListener('change', e => { state.indicators.bb.mult = parseFloat(e.target.value) || 2; recomputeIndicators(); renderSignals(); drawChart(); });

document.querySelectorAll('.tool-btn[data-tool]').forEach(b => b.addEventListener('click', () => {
  state.tool = b.dataset.tool; state.pendingTrend = null;
  document.querySelectorAll('.tool-btn[data-tool]').forEach(x => x.classList.toggle('active', x.dataset.tool === state.tool));
}));
document.getElementById('clearDrawingsBtn').addEventListener('click', () => { state.drawings[`${state.symbol}_${state.timeframe}`] = []; drawChart(); });
document.getElementById('zoomInBtn').addEventListener('click', () => { state.view.visibleCount = Math.max(20, Math.round(state.view.visibleCount * 0.8)); drawChart(); });
document.getElementById('zoomOutBtn').addEventListener('click', () => { state.view.visibleCount = Math.min(state.candles.length, Math.round(state.view.visibleCount * 1.25)); drawChart(); });
document.getElementById('resetZoomBtn').addEventListener('click', () => {
  const isMultiYear = ['1M', '10Y', '20Y', '50Y'].includes(state.timeframe);
  state.view.visibleCount = isMultiYear ? state.candles.length : Math.min(95, state.candles.length);
  state.view.endIndex = state.candles.length - 1 + state.view.rightOffset;
  drawChart();
});

function openTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('active', x.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
  const panel = document.getElementById('tab-' + tabName);
  if (panel) panel.classList.remove('hidden');
}

document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => openTab(b.dataset.tab)));
document.getElementById('openBacktestBtn').addEventListener('click', () => {
  document.getElementById('btTicker').value = state.symbol;
  openTab('backtest');
  document.getElementById('btPrompt').focus();
});

document.querySelectorAll('.chip[data-preset]').forEach(chip => {
  chip.addEventListener('click', () => {
    document.getElementById('btPrompt').value = chip.dataset.preset;
  });
});

function drawEquityCurve(curve, initialCapital) {
  const eqCanvas = document.getElementById('btEquityCanvas');
  if (!eqCanvas || !curve.length) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(240, eqCanvas.clientWidth || 280);
  const h = 110;
  eqCanvas.width = Math.floor(w * dpr);
  eqCanvas.height = Math.floor(h * dpr);
  const ectx = eqCanvas.getContext('2d');
  ectx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const C = themeColors();
  ectx.clearRect(0, 0, w, h);

  const vals = curve.map(p => p.equity);
  const minV = Math.min(initialCapital, ...vals);
  const maxV = Math.max(initialCapital, ...vals);
  const span = (maxV - minV) || 1;
  const pad = 10;
  const toY = v => h - pad - ((v - minV) / span) * (h - pad * 2);

  // Baseline for initial capital
  const yBase = toY(initialCapital);
  ectx.strokeStyle = C.border;
  ectx.setLineDash([3, 3]);
  ectx.beginPath(); ectx.moveTo(0, yBase); ectx.lineTo(w, yBase); ectx.stroke();
  ectx.setLineDash([]);

  const isProfit = vals[vals.length - 1] >= initialCapital;
  const col = isProfit ? C.up : C.down;
  ectx.beginPath();
  for (let i = 0; i < vals.length; i++) {
    const x = (i / Math.max(1, vals.length - 1)) * w;
    const y = toY(vals[i]);
    if (i === 0) ectx.moveTo(x, y); else ectx.lineTo(x, y);
  }
  ectx.strokeStyle = col;
  ectx.lineWidth = 1.8;
  ectx.stroke();

  ectx.lineTo(w, h); ectx.lineTo(0, h); ectx.closePath();
  ectx.fillStyle = col;
  ectx.globalAlpha = 0.14;
  ectx.fill();
  ectx.globalAlpha = 1;
}

function renderBacktestResults(res, engineLabel) {
  const wrap = document.getElementById('btResultsWrap');
  wrap.classList.remove('hidden');

  document.getElementById('btRuleName').textContent = res.rule.name || 'Trading Strategy';
  const srcBadge = document.getElementById('btRuleSource');
  srcBadge.textContent = engineLabel;
  srcBadge.className = `badge mono ${engineLabel.startsWith('AI') ? 'up' : 'muted'}`;
  document.getElementById('btRuleSummary').textContent = res.rule.summary || '';
  document.getElementById('btAiNotes').textContent = res.rule.aiNotes || '';

  const m = res.metrics;
  const fmtPct = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
  const metricItems = [
    ['Total Return', fmtPct(m.totalReturnPct), m.totalReturnPct >= 0 ? 'up' : 'down'],
    ['Buy & Hold', fmtPct(m.buyHoldReturnPct), m.buyHoldReturnPct >= 0 ? 'up' : 'down'],
    ['Final Equity', '$' + m.finalEquity.toLocaleString('en-US', { maximumFractionDigits: 0 }), ''],
    ['Win Rate', `${m.winRatePct.toFixed(1)}% (${m.totalTrades})`, m.winRatePct >= 50 ? 'up' : ''],
    ['Max Drawdown', `-${m.maxDrawdownPct.toFixed(2)}%`, 'down'],
    ['Profit Factor', m.profitFactor.toFixed(2), m.profitFactor >= 1.2 ? 'up' : ''],
  ];
  document.getElementById('btMetricsGrid').innerHTML = metricItems.map(([k, v, cls]) => `
    <div><div class="muted">${k}</div><div class="bold ${cls}">${v}</div></div>
  `).join('');

  drawEquityCurve(res.equityCurve, m.initialCapital);
  document.getElementById('btReview').textContent = res.review;

  document.getElementById('btTradeCount').textContent = `${res.trades.length} trades`;
  const list = document.getElementById('btTradesList');
  if (!res.trades.length) {
    list.innerHTML = '<div class="muted">No trades triggered on this period.</div>';
  } else {
    list.innerHTML = res.trades.slice().reverse().slice(0, 50).map(t => {
      const d1 = new Date(t.entryTime * 1000).toLocaleDateString('en-US', { year: '2-digit', month: 'short', day: 'numeric' });
      const d2 = new Date(t.exitTime * 1000).toLocaleDateString('en-US', { year: '2-digit', month: 'short', day: 'numeric' });
      const isUp = t.pnl >= 0;
      return `
        <div class="trade-row mono">
          <div>
            <div>${d1} → ${d2}</div>
            <div class="muted">${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)} · ${t.reason}</div>
          </div>
          <div class="bold ${isUp ? 'up' : 'down'}" style="text-align:right">
            <div>${isUp ? '+' : ''}${t.pnlPct.toFixed(1)}%</div>
            <div>${isUp ? '+' : ''}$${t.pnl.toFixed(0)}</div>
          </div>
        </div>`;
    }).join('');
  }
}

document.getElementById('backtestForm').addEventListener('submit', async e => {
  e.preventDefault();
  const sym = (document.getElementById('btTicker').value || state.symbol).trim().toUpperCase();
  const interval = document.getElementById('btInterval').value;
  const period = document.getElementById('btPeriod').value;
  const tfLabel = `${INTERVAL_META[interval]?.label || interval} (${period})`;
  const capital = Number(document.getElementById('btCapital').value) || 10000;
  const prompt = document.getElementById('btPrompt').value.trim();
  const statusEl = document.getElementById('btStatus');
  const engineBadge = document.getElementById('btEngineBadge');

  if (!prompt) {
    statusEl.textContent = 'Please describe a trading rule in plain language.';
    return;
  }

  statusEl.textContent = `Loading ${sym} · ${tfLabel} & converting rule...`;
  engineBadge.textContent = 'Running...';

  if (state.symbol !== sym || state.timeframe !== tfLabel || !state.candles.length) {
    await loadMarketData(sym, tfLabel, { interval, period });
  }

  let rule;
  let engineLabel = 'Built-in Parser';
  try {
    const resp = await fetch('/api/backtest-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, symbol: sym, timeframe: tfLabel, initialCapital: capital }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.rule) throw new Error(data.error || 'Parser error');
    rule = data.rule;
    engineLabel = data.engine === 'ai' ? `AI · ${data.model || 'LLM'}` : 'Built-in Parser';
  } catch {
    rule = parseNaturalLanguageRule(prompt, capital);
    engineLabel = 'Local Parser';
  }

  const res = runBacktest(state.candles, rule, { initialCapital: capital });
  if (res.error) {
    statusEl.textContent = res.error;
    engineBadge.textContent = 'Error';
    return;
  }

  state.backtest = { symbol: state.symbol, timeframe: state.timeframe, result: res };
  engineBadge.textContent = engineLabel;
  statusEl.textContent = `Backtest complete (${tfLabel}, ${state.candles.length} bars, ${res.trades.length} trades).`;
  renderBacktestResults(res, engineLabel);
  drawChart();
});

document.getElementById('clearBacktestBtn').addEventListener('click', () => {
  state.backtest = { symbol: null, timeframe: null, result: null };
  document.getElementById('btResultsWrap').classList.add('hidden');
  document.getElementById('btStatus').textContent = 'Backtest markers cleared.';
  drawChart();
});

document.getElementById('sideBuyBtn').addEventListener('click', () => { state.orderSide = 'buy'; document.getElementById('sideBuyBtn').classList.add('active'); document.getElementById('sideSellBtn').classList.remove('active'); renderAccount(); });
document.getElementById('sideSellBtn').addEventListener('click', () => { state.orderSide = 'sell'; document.getElementById('sideSellBtn').classList.add('active'); document.getElementById('sideBuyBtn').classList.remove('active'); renderAccount(); });
document.getElementById('orderType').addEventListener('change', e => { document.getElementById('limitPriceWrap').classList.toggle('hidden', e.target.value !== 'limit'); renderAccount(); });
document.getElementById('orderQty').addEventListener('input', renderAccount);
document.getElementById('placeOrderBtn').addEventListener('click', () => {
  const qty = parseFloat(document.getElementById('orderQty').value);
  const cur = state.candles[state.candles.length - 1]?.c || 0;
  const px = document.getElementById('orderType').value === 'limit' ? parseFloat(document.getElementById('limitPriceInput').value) : cur;
  if (!qty || qty <= 0 || !px) return;
  const signed = state.orderSide === 'buy' ? qty : -qty;
  state.account.cash -= signed * px;
  const pos = state.account.positions[state.symbol] || { qty: 0, avgPrice: px };
  pos.qty += signed;
  if (Math.abs(pos.qty) < 1e-8) delete state.account.positions[state.symbol];
  else state.account.positions[state.symbol] = pos;
  state.account.orders.unshift({ symbol: state.symbol, side: state.orderSide, qty, price: px });
  document.getElementById('orderFeedback').textContent = `Filled ${state.orderSide.toUpperCase()} ${qty} ${state.symbol} @ ${fmtPrice(px)}`;
  renderAccount();
});

canvas.addEventListener('mousemove', e => {
  const r = canvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  state.hover = { active: true, x, y, idx: xToIndex(x) };
  if (state.drag.active) state.view.endIndex = state.drag.startEndIndex - (x - state.drag.startX) / layout.slotW;
  drawChart();
});
canvas.addEventListener('mouseleave', () => { state.hover.active = false; state.drag.active = false; drawChart(); });
canvas.addEventListener('mousedown', e => {
  const r = canvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const k = `${state.symbol}_${state.timeframe}`;
  if (state.tool === 'hline' && y <= layout.mainRect.h) {
    (state.drawings[k] ||= []).push({ type: 'hline', price: yToPrice(y, layout.mainRect, layout.minP, layout.maxP) });
    state.tool = 'crosshair'; drawChart(); return;
  }
  if (state.tool === 'trendline' && y <= layout.mainRect.h) {
    const idx = xToIndex(x), price = yToPrice(y, layout.mainRect, layout.minP, layout.maxP);
    if (!state.pendingTrend) state.pendingTrend = { i1: idx, p1: price };
    else { (state.drawings[k] ||= []).push({ type: 'trendline', ...state.pendingTrend, i2: idx, p2: price }); state.pendingTrend = null; state.tool = 'crosshair'; }
    drawChart(); return;
  }
  state.drag = { active: true, startX: x, startEndIndex: state.view.endIndex };
});
window.addEventListener('mouseup', () => { state.drag.active = false; });
canvas.addEventListener('wheel', e => { e.preventDefault(); state.view.visibleCount = Math.max(20, Math.min(state.candles.length, Math.round(state.view.visibleCount * (e.deltaY > 0 ? 1.12 : 0.89)))); drawChart(); }, { passive: false });
new ResizeObserver(drawChart).observe(wrapper);

loadMarketData('AAPL', '1D');

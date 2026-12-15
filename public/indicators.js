/**
 * Pure technical indicator calculations for OHLCV candlestick series.
 * Shared by the browser app and Node unit tests.
 */

export function calcSMA(candles, period = 20) {
  const out = new Array(candles.length).fill(null);
  if (period < 1) return out;
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].c;
    if (i >= period) sum -= candles[i - period].c;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcEMA(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (period < 1) return out;
  const k = 2 / (period + 1);
  let ema = null;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (ema === null) {
      sum += v;
      count++;
      if (count === period) {
        ema = sum / period;
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

export function calcBollinger(candles, period = 20, mult = 2) {
  const mid = calcSMA(candles, period);
  const upper = new Array(candles.length).fill(null);
  const lower = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = candles[j].c - mid[i];
      sq += d * d;
    }
    const sd = Math.sqrt(sq / period);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
  }
  return { upper, mid, lower };
}

export function calcVWAP(candles) {
  const out = new Array(candles.length).fill(null);
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < candles.length; i++) {
    const tp = (candles[i].h + candles[i].l + candles[i].c) / 3;
    cumPV += tp * candles[i].v;
    cumV += candles[i].v;
    out[i] = cumV > 0 ? cumPV / cumV : tp;
  }
  return out;
}

export function calcRSI(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].c - candles[i - 1].c;
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].c - candles[i - 1].c;
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function calcMACD(candles, fast = 12, slow = 26, signal = 9) {
  const closes = candles.map(c => c.c);
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);
  const macd = closes.map((_, i) =>
    emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null
  );
  const signalLine = calcEMA(macd, signal);
  const hist = macd.map((m, i) =>
    m != null && signalLine[i] != null ? m - signalLine[i] : null
  );
  return { macd, signal: signalLine, hist };
}

export function calcATR(candles, period = 14) {
  if (candles.length < period + 1) return 0;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(c.h - c.l, Math.abs(c.h - prev.c), Math.abs(c.l - prev.c));
    sum += tr;
  }
  return sum / period;
}

export function evaluateSignals(candles, computed, params = { sma: 20, ema: 50, rsi: 14 }) {
  const i = candles.length - 1;
  if (i < 0) return { overall: 'NEUTRAL', buys: 0, sells: 0, neutrals: 0, checks: [] };
  const price = candles[i].c;
  const sma = computed.sma[i];
  const ema = computed.ema[i];
  const rsi = computed.rsi[i];
  const macd = computed.macd.macd[i];
  const macdSig = computed.macd.signal[i];
  const bb = computed.bb;

  const checks = [
    { name: `SMA (${params.sma})`, val: sma, sig: sma == null ? 'Neutral' : price > sma ? 'Buy' : 'Sell' },
    { name: `EMA (${params.ema})`, val: ema, sig: ema == null ? 'Neutral' : price > ema ? 'Buy' : 'Sell' },
    { name: `RSI (${params.rsi})`, val: rsi, sig: rsi == null ? 'Neutral' : rsi < 35 ? 'Buy' : rsi > 65 ? 'Sell' : 'Neutral' },
    { name: 'MACD (12,26,9)', val: macd, sig: macd == null || macdSig == null ? 'Neutral' : macd > macdSig ? 'Buy' : 'Sell' },
    { name: 'Bollinger Bands', val: bb.mid[i], sig: bb.lower[i] == null ? 'Neutral' : price < bb.lower[i] ? 'Buy' : price > bb.upper[i] ? 'Sell' : 'Neutral' },
  ];

  let buys = 0, sells = 0, neutrals = 0;
  for (const c of checks) {
    if (c.sig === 'Buy') buys++;
    else if (c.sig === 'Sell') sells++;
    else neutrals++;
  }
  const score = buys - sells;
  let overall = 'NEUTRAL';
  if (score >= 3) overall = 'STRONG BUY';
  else if (score >= 1) overall = 'BUY';
  else if (score <= -3) overall = 'STRONG SELL';
  else if (score <= -1) overall = 'SELL';

  return { overall, buys, sells, neutrals, checks };
}

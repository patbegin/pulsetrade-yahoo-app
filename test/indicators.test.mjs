import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcSMA, calcEMA, calcBollinger, calcVWAP, calcRSI, calcMACD, calcATR, evaluateSignals
} from '../public/indicators.js';

const sampleCandles = Array.from({ length: 60 }, (_, i) => {
  const base = 100 + i * 0.8 + Math.sin(i / 4) * 2;
  return { t: 1700000000 + i * 86400, o: base - 0.5, h: base + 1.5, l: base - 1.5, c: base, v: 100000 + i * 1000 };
});

test('calcSMA computes exact rolling average', () => {
  const simple = [{ c: 10 }, { c: 20 }, { c: 30 }, { c: 40 }];
  const sma = calcSMA(simple, 2);
  assert.deepEqual(sma, [null, 15, 25, 35]);
});

test('calcEMA produces non-null smoothed values after warmup', () => {
  const ema = calcEMA(sampleCandles.map(c => c.c), 12);
  assert.equal(ema[10], null);
  assert.ok(typeof ema[11] === 'number' && !Number.isNaN(ema[11]));
  assert.ok(ema[59] > ema[11]);
});

test('calcBollinger upper > mid > lower', () => {
  const bb = calcBollinger(sampleCandles, 20, 2);
  assert.equal(bb.mid[18], null);
  assert.ok(bb.upper[59] > bb.mid[59]);
  assert.ok(bb.mid[59] > bb.lower[59]);
});

test('calcVWAP returns weighted average for every bar', () => {
  const vwap = calcVWAP(sampleCandles);
  assert.equal(vwap.length, sampleCandles.length);
  assert.ok(vwap.every(v => typeof v === 'number' && v > 0));
});

test('calcRSI stays within [0, 100] and reflects uptrend', () => {
  const rsi = calcRSI(sampleCandles, 14);
  assert.equal(rsi[13], null);
  assert.ok(rsi[59] > 50 && rsi[59] <= 100);
});

test('calcMACD computes macd, signal, and histogram', () => {
  const { macd, signal, hist } = calcMACD(sampleCandles, 12, 26, 9);
  assert.ok(typeof macd[59] === 'number');
  assert.ok(typeof signal[59] === 'number');
  assert.ok(Math.abs(hist[59] - (macd[59] - signal[59])) < 1e-9);
});

test('calcATR and evaluateSignals return valid structured summary', () => {
  const atr = calcATR(sampleCandles, 14);
  assert.ok(atr > 0);
  const computed = {
    sma: calcSMA(sampleCandles, 20),
    ema: calcEMA(sampleCandles.map(c => c.c), 50),
    bb: calcBollinger(sampleCandles, 20, 2),
    rsi: calcRSI(sampleCandles, 14),
    macd: calcMACD(sampleCandles, 12, 26, 9),
  };
  const sig = evaluateSignals(sampleCandles, computed);
  assert.equal(sig.checks.length, 5);
  assert.equal(sig.buys + sig.sells + sig.neutrals, 5);
  assert.ok(['STRONG BUY', 'BUY', 'NEUTRAL', 'SELL', 'STRONG SELL'].includes(sig.overall));
});

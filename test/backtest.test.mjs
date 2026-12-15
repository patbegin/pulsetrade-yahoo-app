import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNaturalLanguageRule, runBacktest } from '../public/backtest.js';

// Generate cyclical candles that produce clear RSI & SMA crossovers
const cyclicalCandles = Array.from({ length: 240 }, (_, i) => {
  const wave = Math.sin(i / 8) * 18 + i * 0.25;
  const c = 100 + wave;
  return {
    t: 1500000000 + i * 86400,
    o: c - 0.6,
    h: c + 2.2,
    l: c - 2.2,
    c,
    v: 1_000_000 + (i % 5) * 100_000,
  };
});

test('parseNaturalLanguageRule parses RSI + Stop Loss + Take Profit', () => {
  const rule = parseNaturalLanguageRule('Buy when RSI is below 30 and sell when RSI is above 70 with 8% stop loss and 15% take profit');
  assert.equal(rule.entry.length, 1);
  assert.equal(rule.entry[0].left.type, 'rsi');
  assert.equal(rule.entry[0].op, '<');
  assert.equal(rule.entry[0].right.value, 30);
  assert.equal(rule.exit[0].left.type, 'rsi');
  assert.equal(rule.exit[0].op, '>');
  assert.equal(rule.exit[0].right.value, 70);
  assert.equal(rule.stopLossPct, 8);
  assert.equal(rule.takeProfitPct, 15);
});

test('parseNaturalLanguageRule parses Golden Cross / Death Cross', () => {
  const rule = parseNaturalLanguageRule('Buy on golden cross and sell on death cross');
  assert.equal(rule.entry[0].left.type, 'sma');
  assert.equal(rule.entry[0].left.period, 50);
  assert.equal(rule.entry[0].op, 'crosses_above');
  assert.equal(rule.entry[0].right.period, 200);
  assert.equal(rule.exit[0].op, 'crosses_below');
});

test('parseNaturalLanguageRule parses French natural language rule', () => {
  const rule = parseNaturalLanguageRule('Acheter quand price croise au-dessus sma 20 et vendre quand price croise sous sma 20');
  assert.equal(rule.entry[0].left.type, 'price');
  assert.equal(rule.entry[0].op, 'crosses_above');
  assert.equal(rule.entry[0].right.type, 'sma');
  assert.equal(rule.exit[0].op, 'crosses_below');
});

test('runBacktest executes trades and computes metrics & equity curve', () => {
  const rule = parseNaturalLanguageRule('Buy when RSI is below 35 and sell when RSI is above 65', 10000);
  const res = runBacktest(cyclicalCandles, rule, { initialCapital: 10000 });
  assert.ok(res.trades.length > 0, 'Expected at least one trade on cyclical series');
  assert.equal(res.equityCurve.length, cyclicalCandles.length);
  assert.ok(typeof res.metrics.totalReturnPct === 'number');
  assert.ok(typeof res.metrics.maxDrawdownPct === 'number');
  assert.ok(res.metrics.maxDrawdownPct >= 0);
  assert.ok(res.review.length > 10);
});

import { calcSMA, calcEMA, calcBollinger, calcVWAP, calcRSI, calcMACD } from './indicators.js';

/**
 * Deterministic natural-language trading rule parser (English + basic French).
 * Used both as an instant client/server parser and as a reliable fallback
 * when AI Gateway credentials are unavailable.
 */
export function parseNaturalLanguageRule(promptText, initialCapital = 10000) {
  const raw = String(promptText || '').trim();
  const lower = raw.toLowerCase();

  // Extract Stop Loss % and Take Profit % (supports both "8% stop loss" and "stop loss 8%")
  const slMatch =
    lower.match(/(?:stop[\s-]*loss|sl)\s*(?:of|at|is|=)?\s*(\d+(?:\.\d+)?)\s*%?/) ||
    lower.match(/(\d+(?:\.\d+)?)\s*%\s*(?:stop[\s-]*loss|sl)\b/);
  const tpMatch =
    lower.match(/(?:take[\s-]*profit|tp|target)\s*(?:of|at|is|=)?\s*(\d+(?:\.\d+)?)\s*%?/) ||
    lower.match(/(\d+(?:\.\d+)?)\s*%\s*(?:take[\s-]*profit|tp|target)\b/);
  const stopLossPct = slMatch ? parseFloat(slMatch[1]) : null;
  const takeProfitPct = tpMatch ? parseFloat(tpMatch[1]) : null;

  // Split into buy / entry clause and sell / exit clause
  let buyText = lower;
  let sellText = '';
  const splitMatch = lower.match(/(.*?)(?:\b(?:and\s+)?(?:sell|exit|close|vendre|sortir)\b(.*))/);
  if (splitMatch) {
    buyText = splitMatch[1];
    sellText = splitMatch[2];
  }

  function parseOperand(token) {
    const t = token.trim();
    if (/^(?:price|close|stock|prix|cours)$/.test(t)) return { type: 'price' };
    if (/^vwap$/.test(t)) return { type: 'vwap' };
    const smaM = t.match(/^(?:sma|ma)\s*\(?(\d+)\)?$/);
    if (smaM) return { type: 'sma', period: parseInt(smaM[1], 10) };
    const emaM = t.match(/^ema\s*\(?(\d+)\)?$/);
    if (emaM) return { type: 'ema', period: parseInt(emaM[1], 10) };
    const rsiM = t.match(/^rsi(?:\s*\(?(\d+)\)?)?$/);
    if (rsiM) return { type: 'rsi', period: rsiM[1] ? parseInt(rsiM[1], 10) : 14 };
    if (/^(?:macd\s*signal|signal\s*line|signal)$/.test(t)) return { type: 'macd_signal' };
    if (/^macd\s*hist/.test(t)) return { type: 'macd_hist' };
    if (/^macd$/.test(t)) return { type: 'macd' };
    if (/^(?:upper\s*bollinger|bollinger\s*upper|bb\s*upper|upper\s*band)$/.test(t)) return { type: 'bb_upper', period: 20, mult: 2 };
    if (/^(?:lower\s*bollinger|bollinger\s*lower|bb\s*lower|lower\s*band)$/.test(t)) return { type: 'bb_lower', period: 20, mult: 2 };
    if (/^(?:mid(?:dle)?\s*bollinger|bollinger\s*mid|bb\s*mid)$/.test(t)) return { type: 'bb_mid', period: 20, mult: 2 };
    const numM = t.match(/^(-?\d+(?:\.\d+)?)$/);
    if (numM) return { type: 'value', value: parseFloat(numM[1]) };
    return null;
  }

  function extractConditions(clause, isSell) {
    const conds = [];
    if (!clause) return conds;

    // 1. Named shortcuts
    if (/\bgolden\s*cross\b/.test(clause)) {
      conds.push({ left: { type: 'sma', period: 50 }, op: 'crosses_above', right: { type: 'sma', period: 200 } });
    }
    if (/\bdeath\s*cross\b/.test(clause)) {
      conds.push({ left: { type: 'sma', period: 50 }, op: 'crosses_below', right: { type: 'sma', period: 200 } });
    }

    // 2. Explicit indicator comparisons
    const opPattern = '(crosses\\s+above|cross\\s+above|croise\\s+au-dessus|crosses\\s+below|cross\\s+below|croise\\s+sous|drops\\s+below|falls\\s+below|rises\\s+above|is\\s+above|is\\s+below|above|below|over|under|au-dessus\\s+de|sous|>=|<=|>|<)';
    const lhsPattern = '(price|close|prix|vwap|(?:sma|ema|ma)\\s*\\(?\\d+\\)?|rsi(?:\\s*\\(?\\d+\\)?)?|macd\\s*signal|macd\\s*hist|macd|(?:upper|lower|mid(?:dle)?)\\s*(?:bollinger|band)|bb\\s*(?:upper|lower|mid))';
    const rhsPattern = '(price|close|prix|vwap|(?:sma|ema|ma)\\s*\\(?\\d+\\)?|rsi(?:\\s*\\(?\\d+\\)?)?|macd\\s*signal|signal\\s*line|signal|macd|(?:upper|lower|mid(?:dle)?)\\s*(?:bollinger|band)|bb\\s*(?:upper|lower|mid)|-?\\d+(?:\\.\\d+)?)';
    const re = new RegExp(`\\b${lhsPattern}\\s+(?:is\\s+)?${opPattern}\\s+(?:the\\s+)?${rhsPattern}\\b`, 'gi');

    let m;
    while ((m = re.exec(clause)) !== null) {
      const left = parseOperand(m[1]);
      const rawOp = m[2].replace(/\s+/g, ' ').toLowerCase();
      const right = parseOperand(m[3]);
      if (!left || !right) continue;

      let op = '>';
      if (/cross.*above|croise au-dessus/.test(rawOp)) op = 'crosses_above';
      else if (/cross.*below|croise sous/.test(rawOp)) op = 'crosses_below';
      else if (/below|under|sous|<(?!=)/.test(rawOp)) op = '<';
      else if (/<=/.test(rawOp)) op = '<=';
      else if (/>=/.test(rawOp)) op = '>=';
      else if (/above|over|au-dessus|>/.test(rawOp)) op = '>';

      conds.push({ left, op, right });
    }

    // 3. Natural shorthand mentions if no explicit operator matched
    if (conds.length === 0) {
      if (/\brsi\b/.test(clause)) {
        const num = clause.match(/\brsi\b[^0-9]*(\d+(?:\.\d+)?)/);
        const val = num ? parseFloat(num[1]) : (isSell ? 70 : 30);
        conds.push({ left: { type: 'rsi', period: 14 }, op: isSell ? '>' : '<', right: { type: 'value', value: val } });
      }
      if (/\bmacd\b/.test(clause)) {
        conds.push({ left: { type: 'macd' }, op: isSell ? 'crosses_below' : 'crosses_above', right: { type: 'macd_signal' } });
      }
      if (/bollinger|\bbb\b/.test(clause)) {
        conds.push({
          left: { type: 'price' },
          op: isSell ? '>' : '<',
          right: { type: isSell ? 'bb_upper' : 'bb_lower', period: 20, mult: 2 }
        });
      }
      if (/\bvwap\b/.test(clause)) {
        conds.push({ left: { type: 'price' }, op: isSell ? '<' : '>', right: { type: 'vwap' } });
      }
      const maNums = [...clause.matchAll(/\b(sma|ema|ma)\s*\(?(\d+)\)?/g)];
      if (maNums.length >= 2) {
        const t1 = maNums[0][1] === 'ema' ? 'ema' : 'sma';
        const p1 = parseInt(maNums[0][2], 10);
        const t2 = maNums[1][1] === 'ema' ? 'ema' : 'sma';
        const p2 = parseInt(maNums[1][2], 10);
        conds.push({ left: { type: t1, period: p1 }, op: isSell ? 'crosses_below' : 'crosses_above', right: { type: t2, period: p2 } });
      } else if (maNums.length === 1) {
        const t1 = maNums[0][1] === 'ema' ? 'ema' : 'sma';
        const p1 = parseInt(maNums[0][2], 10);
        conds.push({ left: { type: 'price' }, op: isSell ? '<' : '>', right: { type: t1, period: p1 } });
      }
    }
    return conds;
  }

  let entry = extractConditions(buyText, false);
  let exit = extractConditions(sellText, true);

  // If user only described an entry rule (e.g. "Golden cross" or "SMA 20 > SMA 50"), infer mirror exit
  if (entry.length > 0 && exit.length === 0 && stopLossPct == null && takeProfitPct == null) {
    exit = entry.map(c => {
      const inv = {
        '>': '<', '>=': '<=', '<': '>', '<=': '>=',
        crosses_above: 'crosses_below', crosses_below: 'crosses_above'
      };
      if (c.left.type === 'rsi' && c.right.type === 'value') {
        return { left: c.left, op: c.op === '<' ? '>' : '<', right: { type: 'value', value: c.op === '<' ? 70 : 30 } };
      }
      if (c.right.type === 'bb_lower') {
        return { left: c.left, op: '>', right: { type: 'bb_upper', period: c.right.period || 20, mult: c.right.mult || 2 } };
      }
      return { left: c.left, op: inv[c.op] || '<', right: c.right };
    });
  }

  // Fallback default strategy if prompt was completely unrecognized
  if (entry.length === 0) {
    entry = [{ left: { type: 'rsi', period: 14 }, op: '<', right: { type: 'value', value: 30 } }];
    exit = [{ left: { type: 'rsi', period: 14 }, op: '>', right: { type: 'value', value: 70 } }];
  }

  const rule = {
    name: inferStrategyName(entry, raw),
    summary: formatRuleSummary({ entry, exit, stopLossPct, takeProfitPct }),
    entryLogic: /\bor\b/.test(buyText) ? 'OR' : 'AND',
    exitLogic: /\band\b/.test(sellText) ? 'AND' : 'OR',
    entry,
    exit,
    stopLossPct,
    takeProfitPct,
    initialCapital,
    parser: 'deterministic',
  };
  return rule;
}

function inferStrategyName(entry, raw) {
  if (/golden\s*cross/i.test(raw)) return 'Golden Cross Strategy';
  const first = entry[0]?.left?.type;
  if (first === 'rsi') return 'RSI Momentum Strategy';
  if (first === 'macd') return 'MACD Crossover Strategy';
  if (first === 'sma' || first === 'ema') return 'Moving Average Strategy';
  if (entry[0]?.right?.type?.startsWith('bb_')) return 'Bollinger Bands Strategy';
  if (entry[0]?.right?.type === 'vwap') return 'VWAP Trend Strategy';
  return 'Custom Trading Strategy';
}

export function formatOperand(op) {
  if (!op) return '?';
  switch (op.type) {
    case 'price': return 'Price';
    case 'vwap': return 'VWAP';
    case 'sma': return `SMA(${op.period || 20})`;
    case 'ema': return `EMA(${op.period || 50})`;
    case 'rsi': return `RSI(${op.period || 14})`;
    case 'macd': return 'MACD';
    case 'macd_signal': return 'MACD Signal';
    case 'macd_hist': return 'MACD Hist';
    case 'bb_upper': return `BB Upper(${op.period || 20},${op.mult || 2})`;
    case 'bb_mid': return `BB Mid(${op.period || 20})`;
    case 'bb_lower': return `BB Lower(${op.period || 20},${op.mult || 2})`;
    case 'value': return String(op.value);
    default: return op.type;
  }
}

export function formatCondition(c) {
  const opLabels = {
    '>': '>', '>=': '>=', '<': '<', '<=': '<=',
    crosses_above: 'crosses above', crosses_below: 'crosses below'
  };
  return `${formatOperand(c.left)} ${opLabels[c.op] || c.op} ${formatOperand(c.right)}`;
}

export function formatRuleSummary(rule) {
  const eJoin = rule.entryLogic === 'OR' ? ' OR ' : ' AND ';
  const xJoin = rule.exitLogic === 'AND' ? ' AND ' : ' OR ';
  const parts = [];
  if (rule.entry?.length) parts.push(`BUY when ${rule.entry.map(formatCondition).join(eJoin)}`);
  if (rule.exit?.length) parts.push(`SELL when ${rule.exit.map(formatCondition).join(xJoin)}`);
  if (rule.stopLossPct) parts.push(`Stop Loss ${rule.stopLossPct}%`);
  if (rule.takeProfitPct) parts.push(`Take Profit ${rule.takeProfitPct}%`);
  return parts.join(' · ');
}

/**
 * Execute a structured trading rule bar-by-bar on an OHLCV candle array.
 */
export function runBacktest(candles, rule, options = {}) {
  const initialCapital = Number(options.initialCapital ?? rule.initialCapital ?? 10000) || 10000;
  if (!Array.isArray(candles) || candles.length < 5) {
    return {
      error: 'Not enough historical bars to run backtest.',
      trades: [], equityCurve: [], metrics: null, review: ''
    };
  }

  // Precompute all indicator series referenced by entry/exit conditions
  const seriesCache = new Map();
  const closes = candles.map(c => c.c);

  function getSeries(operand) {
    if (!operand) return new Array(candles.length).fill(null);
    if (operand.type === 'value') return new Array(candles.length).fill(Number(operand.value));
    if (operand.type === 'price') return closes;

    const key = JSON.stringify(operand);
    if (seriesCache.has(key)) return seriesCache.get(key);

    let arr;
    switch (operand.type) {
      case 'sma': arr = calcSMA(candles, operand.period || 20); break;
      case 'ema': arr = calcEMA(closes, operand.period || 50); break;
      case 'rsi': arr = calcRSI(candles, operand.period || 14); break;
      case 'vwap': arr = calcVWAP(candles); break;
      case 'macd': arr = calcMACD(candles, 12, 26, 9).macd; break;
      case 'macd_signal': arr = calcMACD(candles, 12, 26, 9).signal; break;
      case 'macd_hist': arr = calcMACD(candles, 12, 26, 9).hist; break;
      case 'bb_upper': arr = calcBollinger(candles, operand.period || 20, operand.mult || 2).upper; break;
      case 'bb_mid': arr = calcBollinger(candles, operand.period || 20, operand.mult || 2).mid; break;
      case 'bb_lower': arr = calcBollinger(candles, operand.period || 20, operand.mult || 2).lower; break;
      default: arr = new Array(candles.length).fill(null);
    }
    seriesCache.set(key, arr);
    return arr;
  }

  function evalCond(c, i) {
    const L = getSeries(c.left);
    const R = getSeries(c.right);
    const lCur = L[i], rCur = R[i];
    if (lCur == null || rCur == null) return false;
    switch (c.op) {
      case '>': return lCur > rCur;
      case '>=': return lCur >= rCur;
      case '<': return lCur < rCur;
      case '<=': return lCur <= rCur;
      case 'crosses_above': {
        if (i < 1 || L[i - 1] == null || R[i - 1] == null) return false;
        return L[i - 1] <= R[i - 1] && lCur > rCur;
      }
      case 'crosses_below': {
        if (i < 1 || L[i - 1] == null || R[i - 1] == null) return false;
        return L[i - 1] >= R[i - 1] && lCur < rCur;
      }
      default: return false;
    }
  }

  function evalGroup(conds, logic, i) {
    if (!conds || conds.length === 0) return false;
    return logic === 'OR' ? conds.some(c => evalCond(c, i)) : conds.every(c => evalCond(c, i));
  }

  let cash = initialCapital;
  let position = null; // { entryIdx, entryTime, entryPrice, qty }
  const trades = [];
  const equityCurve = [];
  let peakEquity = initialCapital;
  let maxDrawdownPct = 0;

  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];

    // 1. Check exits if currently in a position
    if (position) {
      let exitPrice = null;
      let reason = null;

      if (rule.stopLossPct && bar.l <= position.entryPrice * (1 - rule.stopLossPct / 100)) {
        exitPrice = position.entryPrice * (1 - rule.stopLossPct / 100);
        reason = `Stop Loss (-${rule.stopLossPct}%)`;
      } else if (rule.takeProfitPct && bar.h >= position.entryPrice * (1 + rule.takeProfitPct / 100)) {
        exitPrice = position.entryPrice * (1 + rule.takeProfitPct / 100);
        reason = `Take Profit (+${rule.takeProfitPct}%)`;
      } else if (evalGroup(rule.exit, rule.exitLogic || 'OR', i)) {
        exitPrice = bar.c;
        reason = 'Rule Exit';
      }

      if (exitPrice != null) {
        const proceeds = position.qty * exitPrice;
        const cost = position.qty * position.entryPrice;
        const pnl = proceeds - cost;
        const pnlPct = (pnl / cost) * 100;
        cash += proceeds;
        trades.push({
          entryIdx: position.entryIdx,
          exitIdx: i,
          entryTime: position.entryTime,
          exitTime: bar.t,
          entryPrice: position.entryPrice,
          exitPrice,
          qty: position.qty,
          pnl,
          pnlPct,
          reason
        });
        position = null;
      }
    } else {
      // 2. Check entry if flat
      if (evalGroup(rule.entry, rule.entryLogic || 'AND', i)) {
        const qty = cash / bar.c;
        position = { entryIdx: i, entryTime: bar.t, entryPrice: bar.c, qty };
        cash = 0;
      }
    }

    const eq = cash + (position ? position.qty * bar.c : 0);
    equityCurve.push({ t: bar.t, equity: eq });
    if (eq > peakEquity) peakEquity = eq;
    const dd = peakEquity > 0 ? ((peakEquity - eq) / peakEquity) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }

  // Mark-to-market close at end of period if still open
  if (position) {
    const last = candles[candles.length - 1];
    const proceeds = position.qty * last.c;
    const cost = position.qty * position.entryPrice;
    const pnl = proceeds - cost;
    cash += proceeds;
    trades.push({
      entryIdx: position.entryIdx,
      exitIdx: candles.length - 1,
      entryTime: position.entryTime,
      exitTime: last.t,
      entryPrice: position.entryPrice,
      exitPrice: last.c,
      qty: position.qty,
      pnl,
      pnlPct: (pnl / cost) * 100,
      reason: 'End of Period'
    });
    position = null;
  }

  const finalEquity = cash;
  const totalReturnPct = ((finalEquity - initialCapital) / initialCapital) * 100;
  const buyHoldReturnPct = ((candles[candles.length - 1].c - candles[0].c) / candles[0].c) * 100;
  const alphaPct = totalReturnPct - buyHoldReturnPct;

  const wins = trades.filter(t => t.pnl > 0);
  const losses = trades.filter(t => t.pnl <= 0);
  const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 99.9 : 0);
  const winRatePct = trades.length ? (wins.length / trades.length) * 100 : 0;

  // Approximate Sharpe ratio from bar-to-bar equity returns
  const barRets = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    if (prev > 0) barRets.push((equityCurve[i].equity - prev) / prev);
  }
  const meanRet = barRets.length ? barRets.reduce((a, b) => a + b, 0) / barRets.length : 0;
  const variance = barRets.length ? barRets.reduce((a, r) => a + (r - meanRet) ** 2, 0) / barRets.length : 0;
  const sharpe = variance > 0 ? (meanRet / Math.sqrt(variance)) * Math.sqrt(Math.min(252, barRets.length)) : 0;

  const metrics = {
    initialCapital,
    finalEquity,
    totalReturnPct,
    buyHoldReturnPct,
    alphaPct,
    totalTrades: trades.length,
    winRatePct,
    profitFactor,
    maxDrawdownPct,
    sharpe,
    avgTradePct: trades.length ? trades.reduce((s, t) => s + t.pnlPct, 0) / trades.length : 0,
    bestTradePct: trades.length ? Math.max(...trades.map(t => t.pnlPct)) : 0,
    worstTradePct: trades.length ? Math.min(...trades.map(t => t.pnlPct)) : 0,
  };

  const review = buildMetricsReview(metrics, rule);
  return { rule, trades, equityCurve, metrics, review };
}

function buildMetricsReview(m, rule) {
  if (m.totalTrades === 0) {
    return `No trades were triggered for "${rule.name}" over this period. Try loosening your thresholds or selecting a longer timeframe.`;
  }
  const beat = m.alphaPct >= 0
    ? `outperformed Buy & Hold by +${m.alphaPct.toFixed(1)}%`
    : `trailed Buy & Hold by ${Math.abs(m.alphaPct).toFixed(1)}%`;
  const ddNote = m.maxDrawdownPct > 25
    ? 'Drawdown is elevated — consider adding or tightening a stop-loss.'
    : 'Drawdown stayed relatively controlled.';
  return `Executed ${m.totalTrades} trades with a ${m.winRatePct.toFixed(1)}% win rate and ${m.totalReturnPct >= 0 ? '+' : ''}${m.totalReturnPct.toFixed(1)}% total return (${beat}). ${ddNote}`;
}

import { parseNaturalLanguageRule, formatRuleSummary } from '../public/backtest.js';

const SYSTEM_PROMPT = `You convert natural-language trading strategies (in any language) into a strict JSON trading rule object for a backtesting engine.
Return ONLY valid JSON with no markdown fences and no extra prose.

Schema:
{
  "name": "Short strategy name",
  "entryLogic": "AND" | "OR",
  "exitLogic": "OR" | "AND",
  "entry": [ { "left": Operand, "op": Operator, "right": Operand } ],
  "exit":  [ { "left": Operand, "op": Operator, "right": Operand } ],
  "stopLossPct": number | null,
  "takeProfitPct": number | null,
  "aiNotes": "1-2 sentence explanation of how the rule was interpreted and any assumptions made."
}

Operand types:
- { "type": "price" }
- { "type": "vwap" }
- { "type": "sma", "period": number }
- { "type": "ema", "period": number }
- { "type": "rsi", "period": number }
- { "type": "macd" }
- { "type": "macd_signal" }
- { "type": "macd_hist" }
- { "type": "bb_upper", "period": 20, "mult": 2 }
- { "type": "bb_mid", "period": 20, "mult": 2 }
- { "type": "bb_lower", "period": 20, "mult": 2 }
- { "type": "value", "value": number }

Operator values: "<", "<=", ">", ">=", "crosses_above", "crosses_below".
Always provide at least one entry condition. If no exit condition is specified and no stopLossPct/takeProfitPct is given, infer a logical exit condition.`;

const VALID_OPS = new Set(['<', '<=', '>', '>=', 'crosses_above', 'crosses_below']);
const VALID_TYPES = new Set([
  'price', 'vwap', 'sma', 'ema', 'rsi', 'macd', 'macd_signal', 'macd_hist',
  'bb_upper', 'bb_mid', 'bb_lower', 'value'
]);

function isValidCondition(c) {
  return c && c.left && c.right && VALID_OPS.has(c.op) &&
    VALID_TYPES.has(c.left.type) && VALID_TYPES.has(c.right.type);
}

async function parseWithAI(prompt, symbol, timeframe, initialCapital) {
  const gatewayToken = process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN;
  const openaiKey = process.env.OPENAI_API_KEY;
  if (!gatewayToken && !openaiKey) return null;

  const endpoint = gatewayToken
    ? 'https://ai-gateway.vercel.sh/v1/chat/completions'
    : 'https://api.openai.com/v1/chat/completions';
  const model = gatewayToken
    ? (process.env.AI_GATEWAY_MODEL || 'openai/gpt-4o-mini')
    : 'gpt-4o-mini';
  const token = gatewayToken || openaiKey;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Ticker: ${symbol || 'AAPL'}, Timeframe: ${timeframe || '1D'}.\nUser strategy: ${prompt}`
        }
      ]
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!resp.ok) {
    throw new Error(`AI provider HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error('Empty AI response');

  const cleaned = content.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/, '');
  const parsed = JSON.parse(cleaned);
  const entry = Array.isArray(parsed.entry) ? parsed.entry.filter(isValidCondition) : [];
  const exit = Array.isArray(parsed.exit) ? parsed.exit.filter(isValidCondition) : [];
  if (entry.length === 0) throw new Error('AI returned no valid entry rules');

  const rule = {
    name: String(parsed.name || 'AI Trading Strategy'),
    entryLogic: parsed.entryLogic === 'OR' ? 'OR' : 'AND',
    exitLogic: parsed.exitLogic === 'AND' ? 'AND' : 'OR',
    entry,
    exit,
    stopLossPct: typeof parsed.stopLossPct === 'number' && parsed.stopLossPct > 0 ? parsed.stopLossPct : null,
    takeProfitPct: typeof parsed.takeProfitPct === 'number' && parsed.takeProfitPct > 0 ? parsed.takeProfitPct : null,
    initialCapital: Number(initialCapital) || 10000,
    aiNotes: typeof parsed.aiNotes === 'string' ? parsed.aiNotes : '',
    parser: 'ai',
    model,
  };
  rule.summary = formatRuleSummary(rule);
  return rule;
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const prompt = String(body?.prompt || '').trim();
  const symbol = String(body?.symbol || 'AAPL').trim().toUpperCase();
  const timeframe = String(body?.timeframe || '1D').trim();
  const initialCapital = Number(body?.initialCapital) || 10000;

  if (!prompt) {
    return Response.json({ error: 'Please describe your trading rule in plain language.' }, { status: 400 });
  }

  let aiError = null;
  try {
    const aiRule = await parseWithAI(prompt, symbol, timeframe, initialCapital);
    if (aiRule) {
      return Response.json({ rule: aiRule, engine: 'ai', model: aiRule.model });
    }
  } catch (err) {
    aiError = err.message;
  }

  const fallbackRule = parseNaturalLanguageRule(prompt, initialCapital);
  return Response.json({
    rule: fallbackRule,
    engine: 'parser',
    aiFallbackReason: aiError || 'AI Gateway not configured; used built-in natural-language rule parser.',
  });
}

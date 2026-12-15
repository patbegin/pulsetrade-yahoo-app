import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;

// Map UI timeframes to Yahoo Finance v8 chart API interval & range/period
const TIMEFRAME_MAP = {
  '1m':  { interval: '1m',  range: '1d'  },
  '5m':  { interval: '5m',  range: '5d'  },
  '15m': { interval: '15m', range: '5d'  },
  '1H':  { interval: '60m', range: '1mo' },
  '4H':  { interval: '60m', range: '3mo', aggregate: 4 },
  '1D':  { interval: '1d',  range: '1y'  },
  '1W':  { interval: '1wk', range: '5y'  },
  '1M':  { interval: '1mo', years: 10    },
  '10Y': { interval: '1wk', years: 10    },
  '20Y': { interval: '1mo', years: 20    },
  '50Y': { interval: '1mo', years: 50    },
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
};

const cache = new Map();
const CACHE_TTL_MS = 15_000;

function aggregateCandles(candles, groupSize) {
  if (!groupSize || groupSize <= 1) return candles;
  const out = [];
  for (let i = 0; i < candles.length; i += groupSize) {
    const slice = candles.slice(i, i + groupSize);
    if (!slice.length) continue;
    out.push({
      t: slice[0].t,
      o: slice[0].o,
      h: Math.max(...slice.map(c => c.h)),
      l: Math.min(...slice.map(c => c.l)),
      c: slice[slice.length - 1].c,
      v: slice.reduce((acc, c) => acc + c.v, 0),
    });
  }
  return out;
}

async function fetchYahooChart(symbol, tf) {
  const cfg = TIMEFRAME_MAP[tf] || TIMEFRAME_MAP['1D'];
  const cacheKey = `${symbol.toUpperCase()}_${tf}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    return hit.data;
  }

  let query;
  if (cfg.years) {
    const period2 = Math.floor(Date.now() / 1000);
    const period1 = Math.floor(period2 - cfg.years * 365.25 * 86400);
    query = `interval=${cfg.interval}&period1=${period1}&period2=${period2}&includePrePost=false`;
  } else {
    query = `interval=${cfg.interval}&range=${cfg.range}&includePrePost=false`;
  }
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
      'Accept': 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!resp.ok) {
    throw new Error(`Yahoo Finance HTTP ${resp.status}`);
  }
  const json = await resp.json();
  const result = json?.chart?.result?.[0];
  if (!result || !result.timestamp) {
    throw new Error(json?.chart?.error?.description || 'No chart data returned');
  }

  const timestamps = result.timestamp;
  const quote = result.indicators?.quote?.[0] || {};
  let candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    const v = quote.volume?.[i] ?? 0;
    if (o == null || h == null || l == null || c == null) continue;
    candles.push({ t: timestamps[i], o, h, l, c, v });
  }

  if (cfg.aggregate) {
    candles = aggregateCandles(candles, cfg.aggregate);
  }

  const payload = {
    source: 'yahoo_finance',
    symbol: result.meta?.symbol || symbol.toUpperCase(),
    currency: result.meta?.currency || 'USD',
    exchange: result.meta?.exchangeName || '',
    regularMarketPrice: result.meta?.regularMarketPrice ?? candles[candles.length - 1]?.c,
    previousClose: result.meta?.chartPreviousClose ?? result.meta?.previousClose ?? candles[0]?.o,
    timeframe: tf,
    candles,
  };

  cache.set(cacheKey, { ts: Date.now(), data: payload });
  return payload;
}

import { POST as backtestAiPost } from './api/backtest-ai.js';

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (urlObj.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'pulsetrade-yahoo-proxy' });
  }

  if (urlObj.pathname === '/api/backtest-ai' && req.method === 'POST') {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const rawBody = Buffer.concat(chunks).toString('utf-8');
    const webReq = new Request(urlObj.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    });
    const webRes = await backtestAiPost(webReq);
    const text = await webRes.text();
    res.writeHead(webRes.status, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(text);
  }

  if (urlObj.pathname === '/api/chart') {
    const symbol = (urlObj.searchParams.get('symbol') || 'AAPL').trim().toUpperCase();
    const tf = urlObj.searchParams.get('tf') || '1D';
    if (!/^[A-Z0-9.\-^=]{1,16}$/.test(symbol)) {
      return sendJson(res, 400, { error: 'Invalid ticker symbol' });
    }
    try {
      const data = await fetchYahooChart(symbol, tf);
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 502, {
        error: err.message || 'Failed to fetch Yahoo Finance data',
        fallback: true,
        symbol,
        timeframe: tf,
      });
    }
  }

  // Static files from public/
  const relPath = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\/+/, '');
  const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(safePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(safePath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
});

server.listen(PORT, () => {
  console.log(`PulseTrade server listening on http://localhost:${PORT}`);
});

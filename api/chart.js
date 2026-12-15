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

export async function GET(request) {
  const url = new URL(request.url);
  const symbol = (url.searchParams.get('symbol') || 'AAPL').trim().toUpperCase();
  const tf = url.searchParams.get('tf') || '1D';

  if (!/^[A-Z0-9.\-^=]{1,16}$/.test(symbol)) {
    return Response.json({ error: 'Invalid ticker symbol' }, { status: 400 });
  }

  const cfg = TIMEFRAME_MAP[tf] || TIMEFRAME_MAP['1D'];
  let query;
  if (cfg.years) {
    const period2 = Math.floor(Date.now() / 1000);
    const period1 = Math.floor(period2 - cfg.years * 365.25 * 86400);
    query = `interval=${cfg.interval}&period1=${period1}&period2=${period2}&includePrePost=false`;
  } else {
    query = `interval=${cfg.interval}&range=${cfg.range}&includePrePost=false`;
  }
  const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;

  try {
    const resp = await fetch(yahooUrl, {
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

    return Response.json(
      {
        source: 'yahoo_finance',
        symbol: result.meta?.symbol || symbol,
        currency: result.meta?.currency || 'USD',
        exchange: result.meta?.exchangeName || '',
        regularMarketPrice: result.meta?.regularMarketPrice ?? candles[candles.length - 1]?.c,
        previousClose: result.meta?.chartPreviousClose ?? result.meta?.previousClose ?? candles[0]?.o,
        timeframe: tf,
        candles,
      },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=30',
        },
      }
    );
  } catch (err) {
    return Response.json(
      {
        error: err.message || 'Failed to fetch Yahoo Finance data',
        fallback: true,
        symbol,
        timeframe: tf,
      },
      { status: 502 }
    );
  }
}

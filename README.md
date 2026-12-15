# PulseTrade — TradingView & Yahoo Finance Inspired Trading Software

A lightweight, zero-dependency trading and technical analysis web application inspired by TradingView and Yahoo Finance.

## Features
- **Live Yahoo Finance v8 Chart API Proxy** (`server.mjs`) with automatic caching and seamless simulated fallback when offline.
- **Multi-Timeframe Charts**: `1m`, `5m`, `15m`, `1H`, `4H`, `1D`, `1W`, `1M`, `10Y`, `20Y`, and `50Y` with Candles, Hollow Candles, Area, and Line styles.
- **Technical Indicators** (`public/indicators.js`):
  - **Overlays**: SMA (configurable), EMA (configurable), Bollinger Bands (period & σ), VWAP
  - **Oscillators & Volume**: Volume Histogram, RSI (configurable period, 30/70 bands), MACD (12, 26, 9)
- **Drawing Tools**: Crosshair with OHLCV HUD, Trendlines, Horizontal Support/Resistance levels.
- **Technical Summary**: Automated Buy / Neutral / Sell consensus rating and Yahoo Finance style key stats.
- **Paper Trading Simulator**: Virtual $100,000 account, Market & Limit orders, live P&L tracking, and on-chart position entry lines.

## Quick Start

```bash
node server.mjs
```

Then open `http://localhost:3000` in your browser.

## Running Indicator Unit Tests

```bash
node --test test/indicators.test.mjs
```

const express = require('express');
const config = require('./config');
const {
  buildDeepSeekRequest,
  toResponsesResponse,
  toResponsesError,
  streamTranslator,
  toResponsesModels,
  DEEPSEEK_CHAT_URL,
  DEEPSEEK_MODELS_URL,
} = require('./bridge');

const app = express();

// ── Body parsing ───────────────────────────────────────────────────────
app.use(express.json({ limit: '4mb' }));

// ── CORS (Codex may send cross-origin requests) ───────────────────────
app.use((_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (_req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── POST /v1/responses ────────────────────────────────────────────────
app.post('/v1/responses', async (req, res) => {
  const deepseekBody = buildDeepSeekRequest(req.body);
  const isStream = deepseekBody.stream;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${config.deepseek.apiKey}`,
  };

  try {
    const upstream = await fetch(DEEPSEEK_CHAT_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(deepseekBody),
    });

    // ── Non-streaming ────────────────────────────────────────────────
    if (!isStream) {
      const chatResp = await upstream.json();
      if (!upstream.ok) {
        const status = upstream.status;
        return res.status(status).json(toResponsesError(status, chatResp));
      }
      return res.json(toResponsesResponse(chatResp, req.body.model));
    }

    // ── Streaming ────────────────────────────────────────────────────
    if (!upstream.ok) {
      const errBody = await upstream.json().catch(() => ({}));
      return res
        .status(upstream.status)
        .json(toResponsesError(upstream.status, errBody));
    }

    // Relay SSE to the client
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const gen = streamTranslator(asyncIterableReader(reader, decoder), req.body.model);

    for await (const sseChunk of gen) {
      res.write(sseChunk);
    }
    res.end();
  } catch (err) {
    console.error('Bridge error:', err);
    if (!res.headersSent) {
      res.status(502).json(toResponsesError(502, { error: err.message }));
    } else {
      res.end();
    }
  }
});

// ── GET /v1/models (so Codex can see available models) ────────────────
app.get('/v1/models', async (_req, res) => {
  try {
    const upstream = await fetch(DEEPSEEK_MODELS_URL, {
      headers: { Authorization: `Bearer ${config.deepseek.apiKey}` },
    });
    const body = await upstream.json();
    res.json(toResponsesModels(body));
  } catch (err) {
    console.error('Failed to fetch models:', err.message);
    // Fallback: return a synthetic model list so Codex isn't broken
    res.json({
      object: 'list',
      data: [
        {
          id: config.bridgeModel,
          object: 'model',
          created: Math.floor(Date.now() / 1000),
          owned_by: 'deepseek',
        },
      ],
    });
  }
});

// ── Health check ──────────────────────────────────────────────────────
app.get('/v1/health', (_req, res) => res.json({ status: 'ok' }));

// ── Start ─────────────────────────────────────────────────────────────
app.listen(config.port, () => {
  console.log(`\n  🌙 DeepSeek Bridge  v1.0.0`);
  console.log(`  ─────────────────────────────`);
  console.log(`  Server   : http://localhost:${config.port}`);
  console.log(`  Target   : ${config.deepseek.baseUrl}`);
  console.log(`  Model    : ${config.bridgeModel}`);
  console.log(`\n  Configure Codex to use:`);
  console.log(`  http://localhost:${config.port}/v1\n`);
});

// ── Helper: turn a ReadableStream into an async iterable of lines ─────
async function* asyncIterableReader(reader, decoder) {
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) yield line;
    }
    if (buffer.trim()) yield buffer;
  } finally {
    reader.releaseLock();
  }
}

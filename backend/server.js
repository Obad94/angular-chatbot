const express = require('express');
const cors = require('cors');
const axios = require('axios');
const https = require('https');

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;

// CORS with explicit preflight handling
const corsOptions = {
  origin: '*',
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept']
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json());

// Simple health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// Helper to forward upstream stream to SSE
async function handleStreamResponse(prompt, res) {
  // Set headers for SSE
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });

  if (!prompt || String(prompt).trim() === '') {
    res.write(`data: {"error":"Empty prompt"}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  try {
    const allowInsecure = process.env.ALLOW_INSECURE_TLS === '1';
    const httpsAgent = allowInsecure
      ? new https.Agent({ rejectUnauthorized: false })
      : undefined;

    const response = await axios({
      method: 'POST',
      url: 'https://dev.morfbot.me:100/api/v1/chats/chat_locate/',
      headers: {
        accept: 'text/event-stream, application/json;q=0.9, */*;q=0.8',
        Authorization:
          'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE3NTkyMTQ3MjQsInN1YiI6ImNjOWEyNmM4LWNmM2QtNGM1OS1iOTEyLTU3ZmQ5YmYwMTRlNiJ9.2q6yRqcInpNrG0eaHd2zy3s11P9-SjKCLkrkyhhje0M',
        'Content-Type': 'application/json'
      },
      data: {
        prompt,
        llm: 'OPENAI',
        chat_history: [],
        store_ids: ['ASVNHNHANATMD002'],
        stream: true
      },
      responseType: 'stream',
      httpsAgent,
      timeout: 60000
    });

    // Forward upstream lines; preserve newlines and formatting
    response.data.on('data', (chunk) => {
      const text = chunk.toString();
      const lines = text.split('\n'); // Don't filter out empty lines to preserve formatting
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          // Extract the actual data content
          const content = line.substring(6);
          // Preserve newlines by converting them to actual line breaks
          const formattedContent = content.replace(/\\n/g, '\n');
          res.write(`data: ${formattedContent}\n\n`);
        } else if (line.trim()) {
          // Only send non-empty lines that don't start with 'data: '
          const formattedContent = line.replace(/\\n/g, '\n');
          res.write(`data: ${formattedContent}\n\n`);
        } else if (line === '') {
          // Send empty lines as newlines to preserve formatting
          res.write(`data: \n\n`);
        }
      }
    });

    response.data.on('end', () => {
      res.write('data: [DONE]\n\n');
      res.end();
    });

    response.data.on('error', (error) => {
      console.error('Stream error:', error?.message || error);
      res.write(`data: {"error": "Stream error occurred"}\n\n`);
      res.end();
    });
  } catch (error) {
    const msg = (error?.response?.status
      ? `Upstream ${error.response.status}`
      : (error?.code || error?.message || 'Unknown error'));
    console.error('API Error:', msg);
    res.write(`data: {"error": "Failed to connect to API: ${msg}"}\n\n`);
    res.end();
  }
}

// Support POST (fetch fallback)
app.post('/api/chat', async (req, res) => {
  const { prompt } = req.body || {};
  console.log(`[POST] /api/chat prompt length=${(prompt || '').length}`);
  await handleStreamResponse(prompt, res);
});

// Support GET for EventSource (SSE)
app.get('/api/chat', async (req, res) => {
  const prompt = req.query.prompt || '';
  console.log(`[GET] /api/chat prompt length=${String(prompt).length}`);
  await handleStreamResponse(prompt, res);
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
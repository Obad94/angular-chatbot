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
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type'
  });

  if (!prompt || String(prompt).trim() === '') {
    res.write(`data: {"error":"Empty prompt"}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  console.log(`[SSE] Starting stream for prompt: "${prompt.substring(0, 50)}..."`);
  
  // Send a test message first to verify connection
  res.write(`data: {"type":"connection","message":"Connected to server"}\n\n`);

  try {
    const allowInsecure = process.env.ALLOW_INSECURE_TLS === '1';
    const httpsAgent = allowInsecure
      ? new https.Agent({ rejectUnauthorized: false })
      : undefined;

    console.log(`[SSE] Making request to external API...`);
    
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

    console.log(`[SSE] External API response received, status: ${response.status}`);

    // Buffer chunks until we get complete lines (newline-based buffering)
    let buffer = '';
    
    const sendCompleteLines = () => {
      const lines = buffer.split('\n');
      // Keep the last incomplete line in buffer
      buffer = lines.pop() || '';
      
      // Send all complete lines
      for (const line of lines) {
        if (line || buffer.length === 0) { // Send line even if empty to preserve formatting
          console.log(`[SSE] Sending line: ${line.substring(0, 100)}...`);
          res.write(`data: ${line}\n\n`);
        }
      }
    };
    
    response.data.on('data', (chunk) => {
      const chunkStr = chunk.toString();
      
      // Remove UUID markers
      const cleanChunk = chunkStr.replace(/\[\[UUID\]\].*?\[\[\/UUID\]\]/g, '');
      buffer += cleanChunk;
      
      // Send complete lines when we encounter newlines
      if (cleanChunk.includes('\n')) {
        sendCompleteLines();
      }
    });

    response.data.on('end', () => {
      console.log(`[SSE] Stream ended`);
      
      // Send any remaining content in buffer (final incomplete line)
      if (buffer.trim()) {
        console.log(`[SSE] Sending final buffer: ${buffer.substring(0, 100)}...`);
        res.write(`data: ${buffer}\n\n`);
      }
      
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
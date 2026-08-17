const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'shuttle';
const GIST_ID = process.env.GIST_ID;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

const DEFAULT = {
  players: [],
  settings: { courts: 3, dur: 15, fmt: 'mixed', startTime: '15:00', endTime: '17:00' },
  rounds: [],
  nid: 1
};

// In-memory cache (fast reads, persisted via Gist)
let stateCache = null;

async function loadFromGist() {
  if (!GIST_ID || !GITHUB_TOKEN) return { ...DEFAULT };
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return JSON.parse(data.files['state.json'].content);
  } catch (e) {
    console.error('Gist load error:', e.message);
    return { ...DEFAULT };
  }
}

async function saveToGist(state) {
  if (!GIST_ID || !GITHUB_TOKEN) return;
  try {
    await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ files: { 'state.json': { content: JSON.stringify(state) } } })
    });
  } catch (e) {
    console.error('Gist save error:', e.message);
  }
}

function getState() { return stateCache ?? { ...DEFAULT }; }

// SSE broadcast
const clients = new Set();
function broadcast(data) {
  const msg = `data: ${JSON.stringify(data)}\n\n`;
  clients.forEach(c => { try { c.write(msg); } catch {} });
}

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function auth(req, res, next) {
  if (req.headers['x-admin-key'] === ADMIN_KEY) return next();
  res.status(401).json({ error: 'Unauthorized' });
}

// Page routes
app.get('/display', (req, res) => res.sendFile(path.join(__dirname, 'public', 'display.html')));
app.get('/admin',   (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Public: read state
app.get('/api/state', (req, res) => res.json(getState()));

// Admin: write state
app.post('/api/state', auth, async (req, res) => {
  if (!req.body.data) return res.status(400).json({ error: 'No data' });
  stateCache = req.body.data;
  broadcast(req.body.data);
  res.json({ ok: true });
  // Persist to Gist in the background (non-blocking for client)
  saveToGist(req.body.data).catch(console.error);
});

// SSE stream for live updates
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  clients.add(res);
  res.write(`data: ${JSON.stringify(getState())}\n\n`);
  req.on('close', () => clients.delete(res));
});

// Load state from Gist on startup, then start listening
loadFromGist().then(state => {
  stateCache = state;
  app.listen(PORT, () => {
    console.log(`🏸 Running on http://localhost:${PORT}  (admin key: ${ADMIN_KEY})`);
    console.log(`📦 Loaded: ${state.players.length} players, ${state.rounds.length} rounds`);
  });
}).catch(err => {
  console.error('Startup error:', err);
  stateCache = { ...DEFAULT };
  app.listen(PORT);
});

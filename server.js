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

// ─── Friendly match 2026/12/27: open scoring, no admin key ───
// Scores live in a separate Gist file (friendly.json) so the main state is untouched.
const FRIENDLY_IDS = new Set([
  ...Array.from({ length: 21 }, (_, i) => 'M' + String(i + 1).padStart(2, '0')),
  'F1', 'F2', 'F3'
]);
let friendlyScores = {};
const friendlyClients = new Set();
let friendlySaveTimer = null;

async function loadFriendly() {
  if (!GIST_ID || !GITHUB_TOKEN) return {};
  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const file = data.files['friendly.json'];
    return file ? JSON.parse(file.content) : {};
  } catch (e) {
    console.error('Friendly load error:', e.message);
    return {};
  }
}

// Coalesce bursts of score edits into one Gist write
function scheduleFriendlySave() {
  if (!GIST_ID || !GITHUB_TOKEN) return;
  clearTimeout(friendlySaveTimer);
  friendlySaveTimer = setTimeout(() => {
    fetch(`https://api.github.com/gists/${GIST_ID}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ files: { 'friendly.json': { content: JSON.stringify(friendlyScores) } } })
    }).then(r => { if (!r.ok) console.error('Friendly save error: HTTP', r.status); })
      .catch(e => console.error('Friendly save error:', e.message));
  }, 2000);
}

function cleanScore(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : undefined;
}

app.get('/friendly', (req, res) => res.sendFile(path.join(__dirname, 'public', 'friendly.html')));

app.get('/api/friendly', (req, res) => res.json(friendlyScores));

app.post('/api/friendly/score', (req, res) => {
  const { id } = req.body || {};
  const s1 = cleanScore(req.body?.s1), s2 = cleanScore(req.body?.s2);
  if (!FRIENDLY_IDS.has(id) || s1 === undefined || s2 === undefined) {
    return res.status(400).json({ error: '比分格式不正確' });
  }
  friendlyScores[id] = { s1, s2, at: Date.now() };
  const msg = `data: ${JSON.stringify({ [id]: friendlyScores[id] })}\n\n`;
  friendlyClients.forEach(c => { try { c.write(msg); } catch {} });
  res.json({ ok: true });
  scheduleFriendlySave();
});

app.get('/api/friendly/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  friendlyClients.add(res);
  res.write(`data: ${JSON.stringify(friendlyScores)}\n\n`);
  // Keep the connection alive through proxies that drop idle streams
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  req.on('close', () => { clearInterval(ping); friendlyClients.delete(res); });
});

// Load state from Gist on startup, then start listening
Promise.all([loadFromGist(), loadFriendly().then(s => { friendlyScores = s; })]).then(([state]) => {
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

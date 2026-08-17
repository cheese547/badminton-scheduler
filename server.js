const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'shuttle';
const STATE_FILE = path.join(__dirname, 'state.json');

const DEFAULT = {
  players: [],
  settings: { courts: 3, dur: 15, fmt: 'mixed', startTime: '15:00', endTime: '17:00' },
  rounds: [],
  nid: 1
};

function load() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { ...DEFAULT }; }
}
function dump(data) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(data));
}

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
app.get('/api/state', (req, res) => res.json(load()));

// Admin: write state
app.post('/api/state', auth, (req, res) => {
  if (!req.body.data) return res.status(400).json({ error: 'No data' });
  dump(req.body.data);
  broadcast(req.body.data);
  res.json({ ok: true });
});

// SSE stream for live updates
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  clients.add(res);
  res.write(`data: ${JSON.stringify(load())}\n\n`);
  req.on('close', () => clients.delete(res));
});

app.listen(PORT, () => console.log(`🏸 Running on http://localhost:${PORT}  (admin key: ${ADMIN_KEY})`));

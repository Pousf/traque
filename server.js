'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 15;
const MAX_ROOMS = 200;
const IDLE_MS = 2 * 60 * 60 * 1000;

const FILES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') return res.end('ok');
  const f = FILES[url];
  if (!f) { res.writeHead(404); return res.end('Introuvable'); }
  res.writeHead(200, { 'Content-Type': f[1] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
  fs.createReadStream(path.join(__dirname, 'public', f[0])).pipe(res);
});

const rooms = new Map();

const num = (v, min, max, def) => (Number.isFinite(+v) ? Math.min(max, Math.max(min, +v)) : def);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 5 }, () => abc[crypto.randomInt(abc.length)]).join(''); }
  while (rooms.has(c));
  return c;
}

function createRoom() {
  const room = {
    code: newCode(),
    players: new Map(),
    hostId: null,
    state: 'lobby', // lobby | headstart | running | ended
    settings: { duration: 30, headStart: 5, radiusStart: 300, radiusEnd: 100, interval: 120 },
    startAt: 0, endAt: 0, nextPing: 0, circles: [], chat: [], winner: null,
    touched: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, name) {
  const p = {
    id: crypto.randomUUID(), token: crypto.randomUUID(), name,
    role: room.players.size === 0 ? 'hunted' : 'hunter',
    caught: false, pos: null, ws: null,
  };
  room.players.set(p.id, p);
  if (!room.hostId) room.hostId = p.id;
  return p;
}

const send = (p, msg) => { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg)); };

// Ce que CE joueur a le droit de voir. La position exacte d'un chassé ne sort jamais d'ici.
function viewFor(room, me) {
  const now = Date.now();
  const hunter = me.role === 'hunter';
  return {
    type: 'state',
    code: room.code,
    state: room.state,
    settings: room.settings,
    me: { id: me.id, role: me.role, caught: me.caught, host: room.hostId === me.id },
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, role: p.role, caught: p.caught,
      online: !!p.ws, host: room.hostId === p.id, located: !!p.pos,
    })),
    now, startAt: room.startAt, endAt: room.endAt, nextPing: room.nextPing,
    winner: room.winner,
    // Chasseurs : tous les cercles. Chassé : seulement le sien.
    circles: room.circles.filter(c => hunter || c.id === me.id),
    hunters: hunter
      ? [...room.players.values()]
          .filter(p => p.role === 'hunter' && p.id !== me.id && p.pos)
          .map(p => ({ id: p.id, name: p.name, lat: p.pos.lat, lng: p.pos.lng, age: now - p.pos.at }))
      : [],
  };
}

function broadcast(room) {
  for (const p of room.players.values()) if (p.ws) send(p, viewFor(room, p));
}

function currentRadius(room, now) {
  const { radiusStart, radiusEnd } = room.settings;
  const huntStart = room.startAt + room.settings.headStart * 60000;
  const t = Math.min(1, Math.max(0, (now - huntStart) / Math.max(1, room.endAt - huntStart)));
  return Math.round(radiusStart + (radiusEnd - radiusStart) * t);
}

// Centre tiré au hasard autour de la vraie position, qui reste toujours dans le cercle.
function makeCircle(p, radius, now) {
  const d = Math.sqrt(Math.random()) * radius * 0.8;
  const a = Math.random() * 2 * Math.PI;
  const lat = p.pos.lat + (d * Math.cos(a)) / 111320;
  const lng = p.pos.lng + (d * Math.sin(a)) / (111320 * Math.max(0.01, Math.cos(p.pos.lat * Math.PI / 180)));
  return { id: p.id, name: p.name, lat, lng, radius, at: now, age: now - p.pos.at };
}

const activeHunted = room => [...room.players.values()].filter(p => p.role === 'hunted' && !p.caught);

function ping(room, now) {
  const radius = currentRadius(room, now);
  room.circles = activeHunted(room).filter(p => p.pos).map(p => makeCircle(p, radius, now));
  room.nextPing = now + room.settings.interval * 1000;
}

function end(room, winner) {
  room.state = 'ended';
  room.winner = winner;
  room.circles = [];
}

function tick() {
  const now = Date.now();
  for (const room of rooms.values()) {
    if ([...room.players.values()].some(p => p.ws)) room.touched = now;
    else if (now - room.touched > IDLE_MS) { rooms.delete(room.code); continue; }

    if (room.state !== 'headstart' && room.state !== 'running') continue;
    if (now >= room.endAt) { end(room, 'hunted'); broadcast(room); continue; }

    const huntStart = room.startAt + room.settings.headStart * 60000;
    if (room.state === 'headstart' && now >= huntStart) {
      room.state = 'running';
      ping(room, now);
      broadcast(room);
    } else if (room.state === 'running') {
      // Un chassé sans GPS au dernier relevé apparaît dès que sa position arrive.
      const missing = activeHunted(room).filter(p => p.pos && !room.circles.some(c => c.id === p.id));
      if (now >= room.nextPing) { ping(room, now); broadcast(room); }
      else if (missing.length) {
        for (const p of missing) room.circles.push(makeCircle(p, currentRadius(room, now), now));
        broadcast(room);
      } else if (now - (room.lastSync || 0) >= 4000) { room.lastSync = now; broadcast(room); }
    } else if (now - (room.lastSync || 0) >= 4000) { room.lastSync = now; broadcast(room); }
  }
}

function handle(ws, msg) {
  let { room, player } = ws;

  if (msg.type === 'create' || msg.type === 'join' || msg.type === 'resume') {
    if (player) return;
    if (msg.type === 'resume') {
      room = rooms.get(clean(msg.code, 5).toUpperCase());
      player = room && [...room.players.values()].find(p => p.token === msg.token);
      if (!player) return ws.send(JSON.stringify({ type: 'gone' }));
      if (player.ws && player.ws !== ws) { player.ws.player = null; player.ws.close(); }
    } else {
      const name = clean(msg.name, 20);
      const fail = text => ws.send(JSON.stringify({ type: 'error', text }));
      if (!name) return fail('Choisis un pseudo.');
      if (msg.type === 'create') {
        if (rooms.size >= MAX_ROOMS) return fail('Trop de parties en cours.');
        room = createRoom();
      } else {
        room = rooms.get(clean(msg.code, 5).toUpperCase());
        if (!room) return fail('Code introuvable.');
        if (room.state !== 'lobby') return fail('La partie a déjà commencé.');
        if (room.players.size >= MAX_PLAYERS) return fail('La partie est complète.');
      }
      player = addPlayer(room, name);
    }
    player.ws = ws;
    ws.room = room;
    ws.player = player;
    send(player, { type: 'joined', code: room.code, token: player.token });
    if (player.role === 'hunter') send(player, { type: 'history', messages: room.chat });
    return broadcast(room);
  }

  if (!player) return;
  const host = room.hostId === player.id;

  switch (msg.type) {
    case 'pos': {
      const lat = +msg.lat, lng = +msg.lng;
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
      const first = !player.pos;
      player.pos = { lat, lng, at: Date.now() };
      if (first) broadcast(room);
      break;
    }
    case 'role': {
      if (!host || room.state !== 'lobby') return;
      const p = room.players.get(msg.id);
      if (!p || !['hunter', 'hunted'].includes(msg.role)) return;
      p.role = msg.role;
      send(p, { type: 'history', messages: p.role === 'hunter' ? room.chat : [] });
      broadcast(room);
      break;
    }
    case 'settings': {
      if (!host || room.state !== 'lobby') return;
      const s = room.settings, n = msg.settings || {};
      s.duration = num(n.duration, 5, 240, s.duration);
      s.headStart = num(n.headStart, 0, 60, s.headStart);
      s.radiusStart = num(n.radiusStart, 50, 3000, s.radiusStart);
      s.radiusEnd = Math.min(s.radiusStart, num(n.radiusEnd, 30, 3000, s.radiusEnd));
      s.interval = num(n.interval, 15, 600, s.interval);
      broadcast(room);
      break;
    }
    case 'start': {
      if (!host || room.state !== 'lobby') return;
      const all = [...room.players.values()];
      if (!all.some(p => p.role === 'hunter') || !all.some(p => p.role === 'hunted')) {
        return send(player, { type: 'error', text: 'Il faut au moins un chasseur et un chassé.' });
      }
      const now = Date.now();
      room.startAt = now;
      // La durée de chasse commence après l'avance.
      room.endAt = now + (room.settings.headStart + room.settings.duration) * 60000;
      room.state = 'headstart';
      room.circles = [];
      room.winner = null;
      tick();
      broadcast(room);
      break;
    }
    case 'caught': {
      if (player.role !== 'hunted' || player.caught || !['headstart', 'running'].includes(room.state)) return;
      player.caught = true;
      room.circles = room.circles.filter(c => c.id !== player.id);
      for (const p of room.players.values()) {
        if (p.role === 'hunter') send(p, { type: 'notice', text: `${player.name} a été attrapé !` });
      }
      if (!activeHunted(room).length) end(room, 'hunters');
      broadcast(room);
      break;
    }
    case 'chat': {
      if (player.role !== 'hunter') return;
      const text = clean(msg.text, 300);
      if (!text || Date.now() - (player.lastChat || 0) < 500) return;
      player.lastChat = Date.now();
      const m = { from: player.name, fromId: player.id, text, at: Date.now() };
      room.chat.push(m);
      if (room.chat.length > 100) room.chat.shift();
      for (const p of room.players.values()) if (p.role === 'hunter') send(p, { type: 'chat', message: m });
      break;
    }
    case 'reset': {
      if (!host || room.state !== 'ended') return;
      room.state = 'lobby';
      room.winner = null;
      room.circles = [];
      room.chat = [];
      for (const p of room.players.values()) { p.caught = false; send(p, { type: 'history', messages: [] }); }
      broadcast(room);
      break;
    }
    case 'leave': {
      room.players.delete(player.id);
      room.circles = room.circles.filter(c => c.id !== player.id);
      ws.player = null;
      ws.room = null;
      if (room.hostId === player.id) room.hostId = room.players.keys().next().value || null;
      if (!room.players.size) return rooms.delete(room.code);
      if (['headstart', 'running'].includes(room.state)) {
        if (!activeHunted(room).length) end(room, 'hunters');
        else if (![...room.players.values()].some(p => p.role === 'hunter')) end(room, 'hunted');
      }
      broadcast(room);
      break;
    }
  }
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', data => {
    try {
      const msg = JSON.parse(data);
      if (msg && typeof msg === 'object') handle(ws, msg);
    } catch (e) { console.error(e.message); }
  });
  ws.on('close', () => {
    if (ws.player && ws.player.ws === ws) { ws.player.ws = null; broadcast(ws.room); }
  });
});

setInterval(tick, 1000);
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`Traque sur le port ${PORT}`));

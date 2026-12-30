'use strict';
const $ = s => document.querySelector(s);
const el = (tag, text) => { const e = document.createElement(tag); if (text != null) e.textContent = text; return e; };
const store = {
  get(k) { try { return sessionStorage.getItem(k) || localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); localStorage.setItem(k, v); } catch {} },
  del(k) { try { sessionStorage.removeItem(k); localStorage.removeItem(k); } catch {} },
};

let ws, state, offset = 0, myPos, lastSent = 0, watchId, wakeLock, unread = 0, retry = 1000;
let map, layer, meMarker, fitted = false;
let session = null;
try { session = JSON.parse(store.get('traque')); } catch {}

const linkCode = new URLSearchParams(location.search).get('p');
if (linkCode) {
  $('#code').value = linkCode.toUpperCase();
  if (session && session.code !== linkCode.toUpperCase()) session = null;
}
$('#name').value = store.get('traqueName') || '';

function banner(text, ms = 4000) {
  const b = $('#banner');
  b.textContent = text;
  b.hidden = !text;
  clearTimeout(banner.t);
  if (text && ms) banner.t = setTimeout(() => { b.hidden = true; }, ms);
}

const send = msg => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(msg)); return true; } return false; };

function connect(first) {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  const waking = setTimeout(() => banner('Connexion au serveur… (jusqu\'à 1 minute s\'il dormait)', 0), 2500);
  ws.onopen = () => {
    clearTimeout(waking);
    banner('');
    retry = 1000;
    if (first) send(first);
    else if (session) send({ type: 'resume', ...session });
  };
  ws.onmessage = e => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    clearTimeout(waking);
    if (!session) return;
    banner('Connexion perdue, nouvelle tentative…', 0);
    setTimeout(() => connect(), retry);
    retry = Math.min(retry * 2, 10000);
  };
}

function onMessage(m) {
  if (m.type === 'joined') {
    session = { code: m.code, token: m.token };
    store.set('traque', JSON.stringify(session));
    history.replaceState(null, '', `?p=${m.code}`);
    startGps();
    keepAwake();
  } else if (m.type === 'state') {
    state = m;
    offset = m.now - Date.now();
    render();
  } else if (m.type === 'history') {
    $('#messages').replaceChildren();
    m.messages.forEach(x => addMessage(x));
  } else if (m.type === 'chat') {
    addMessage(m.message);
    if ($('#chat').hidden && m.message.fromId !== state?.me.id) { unread++; showUnread(); }
  } else if (m.type === 'notice' || m.type === 'error') {
    banner(m.text);
  } else if (m.type === 'gone') {
    goHome('Cette partie n\'existe plus.');
  }
}

function goHome(text) {
  store.del('traque');
  session = null;
  state = null;
  fitted = false;
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  myPos = null;
  wakeLock?.release().catch(() => {});
  $('#messages').replaceChildren();
  unread = 0;
  showUnread();
  for (const id of ['lobby', 'game', 'chat']) $('#' + id).hidden = true;
  $('#home').hidden = false;
  history.replaceState(null, '', location.pathname);
  if (text) banner(text);
}

/* GPS et écran */
function startGps() {
  if (watchId != null) return;
  if (!navigator.geolocation) return banner('Ce navigateur ne donne pas accès au GPS.', 0);
  watchId = navigator.geolocation.watchPosition(p => {
    myPos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
    sendPos(false);
    drawMe();
    if (state?.state === 'lobby') renderGps();
  }, err => banner(err.code === 1
    ? 'Autorise la localisation dans les réglages du navigateur, puis recharge la page.'
    : 'Signal GPS introuvable pour le moment.', 8000),
  { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}
function sendPos(force) {
  if (!myPos || (!force && Date.now() - lastSent < 3000)) return;
  if (send({ type: 'pos', lat: myPos.lat, lng: myPos.lng })) lastSent = Date.now();
}
// Renvoie la position même à l'arrêt, ce qui garde aussi le serveur éveillé.
setInterval(() => { if (session) sendPos(true); }, 15000);

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && session) { keepAwake(); sendPos(true); }
});

/* Affichage */
function render() {
  const inLobby = state.state === 'lobby';
  $('#home').hidden = true;
  $('#lobby').hidden = !inLobby;
  $('#game').hidden = inLobby;
  inLobby ? renderLobby() : renderGame();
}

function renderGps() {
  $('#gpsLobby').textContent = myPos ? `GPS actif (précision ${Math.round(myPos.accuracy)} m)` : 'Recherche du GPS…';
}

function renderLobby() {
  fitted = false;
  $('#lobbyCode').textContent = state.code;
  renderGps();
  const host = state.me.host;
  // Ne pas reconstruire la liste pendant qu'un menu est ouvert.
  const key = JSON.stringify([state.players, host]);
  if (renderLobby.key !== key) {
    renderLobby.key = key;
    $('#players').replaceChildren(...state.players.map(p => {
      const li = el('li');
      li.append(el('span', `${p.name}${p.host ? ' ★' : ''}${p.online ? '' : ' (déconnecté)'}${p.located ? '' : ' · sans GPS'}`));
      if (host) {
        const s = el('select');
        s.append(new Option('Chasseur', 'hunter'), new Option('Chassé', 'hunted'));
        s.value = p.role;
        s.onchange = () => send({ type: 'role', id: p.id, role: s.value });
        li.append(s);
      } else li.append(el('strong', p.role === 'hunter' ? 'Chasseur' : 'Chassé'));
      return li;
    }));
  }
  for (const i of document.querySelectorAll('[data-k]')) {
    i.disabled = !host;
    if (document.activeElement !== i) i.value = state.settings[i.dataset.k];
  }
  $('#start').hidden = !host;
  $('#waiting').hidden = host;
}

function initMap() {
  if (map) return;
  map = L.map('map').setView([46.6, 2.4], 5);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
}

function drawMe() {
  if (!map || !myPos) return;
  const ll = [myPos.lat, myPos.lng];
  if (!meMarker) meMarker = L.circleMarker(ll, { radius: 8, color: '#fff', fillColor: '#1d74f5', fillOpacity: 1 }).addTo(map);
  else meMarker.setLatLng(ll);
  if (!fitted) { fitted = true; map.setView(ll, 15); }
}

function renderGame() {
  initMap();
  map.invalidateSize();
  drawMe();
  const me = state.me, hunter = me.role === 'hunter';
  $('#role').textContent = hunter ? 'Chasseur' : me.caught ? 'Attrapé' : 'Chassé';
  $('#chatBtn').hidden = !hunter;
  if (!hunter) $('#chat').hidden = true;
  $('#caught').hidden = hunter || me.caught || state.state === 'ended';

  layer.clearLayers();
  for (const c of state.circles) {
    const old = c.age > 60000 ? ' (position ancienne)' : '';
    L.circle([c.lat, c.lng], { radius: c.radius, color: '#e0342b', weight: 3, fillOpacity: 0.12 })
      .bindTooltip(el('span', (hunter ? c.name : 'Ce que voient les chasseurs') + old), { permanent: true, direction: 'center' })
      .addTo(layer);
  }
  for (const h of state.hunters) {
    L.circleMarker([h.lat, h.lng], { radius: 7, color: '#fff', fillColor: '#ff7a1a', fillOpacity: h.age > 60000 ? 0.3 : 1 })
      .bindTooltip(el('span', h.name), { permanent: true, direction: 'top' })
      .addTo(layer);
  }

  $('#end').hidden = state.state !== 'ended';
  if (state.state === 'ended') {
    $('#winner').textContent = state.winner === 'hunters' ? 'Victoire des chasseurs !' : 'Victoire des chassés !';
    $('#reset').hidden = !me.host;
  }
  tickClock();
}

const fmt = ms => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function tickClock() {
  if (!state || state.state === 'lobby') return;
  const now = Date.now() + offset;
  const hunter = state.me.role === 'hunter';
  const left = state.players.filter(p => p.role === 'hunted' && !p.caught).length;
  if (state.state === 'headstart') {
    $('#clock').textContent = fmt(state.startAt + state.settings.headStart * 60000 - now);
    $('#status').textContent = hunter ? 'Attends, les chassés prennent de l\'avance' : 'Fuis !';
  } else if (state.state === 'running') {
    $('#clock').textContent = fmt(state.endAt - now);
    const none = hunter && !state.circles.length ? ' · GPS des chassés attendu' : '';
    $('#status').textContent = `${left} chassé(s) libre(s) · cercle dans ${fmt(state.nextPing - now)}${none}`;
  } else {
    $('#clock').textContent = '0:00';
    $('#status').textContent = 'Partie terminée';
  }
}
setInterval(tickClock, 500);

/* Chat */
function addMessage(m) {
  const li = el('li');
  li.append(el('strong', m.from + ' : '), m.text);
  $('#messages').append(li);
  $('#messages').scrollTop = 1e9;
}
function showUnread() {
  $('#unread').textContent = `(${unread})`;
  $('#unread').hidden = !unread;
}

/* Boutons */
function enter(type) {
  const name = $('#name').value.trim();
  const code = $('#code').value.trim().toUpperCase();
  if (!name) return banner('Choisis un pseudo.');
  if (type === 'join' && code.length !== 5) return banner('Le code fait 5 caractères.');
  store.set('traqueName', name);
  const msg = { type, name, code };
  if (ws && ws.readyState === 1) send(msg);
  else if (!ws || ws.readyState !== 0) connect(msg);
}
$('#create').onclick = () => enter('create');
$('#join').onclick = () => enter('join');
$('#start').onclick = () => send({ type: 'start' });
$('#reset').onclick = () => send({ type: 'reset' });
$('#caught').onclick = () => { if (confirm('Confirmer que tu as été attrapé ?')) send({ type: 'caught' }); };
document.querySelectorAll('.leave').forEach(b => b.onclick = () => {
  if (!confirm('Quitter la partie ?')) return;
  if (send({ type: 'leave' })) goHome();
  else banner('Pas de connexion, réessaie.');
});
document.querySelectorAll('[data-k]').forEach(i => i.onchange = () => send({ type: 'settings', settings: { [i.dataset.k]: i.value } }));
$('#share').onclick = async () => {
  const url = `${location.origin}/?p=${state.code}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Traque', url });
    else { await navigator.clipboard.writeText(url); banner('Lien copié.'); }
  } catch { banner(url, 15000); }
};
$('#recenter').onclick = () => { if (myPos) map.setView([myPos.lat, myPos.lng], 16); else banner('GPS pas encore trouvé.'); };
$('#chatBtn').onclick = () => { $('#chat').hidden = false; unread = 0; showUnread(); $('#messages').scrollTop = 1e9; };
$('#chatClose').onclick = () => { $('#chat').hidden = true; };
$('#chatForm').onsubmit = e => {
  e.preventDefault();
  const text = $('#chatInput').value.trim();
  if (text && send({ type: 'chat', text })) $('#chatInput').value = '';
};

if (session) connect();

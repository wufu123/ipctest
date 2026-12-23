import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  createGame, rollDice, applyMove, legalMoves, chooseAutoPlan, COLORS,
} from '../shared/rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT || 8787);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let filePath = path.join(DIST, decodeURIComponent(url.pathname));
  if (url.pathname === '/' || !path.extname(filePath)) {
    filePath = path.join(DIST, 'index.html');
  }
  if (!filePath.startsWith(DIST) || !fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws' });

/** @type {Map<string, any>} */
const rooms = new Map();
let seqId = 0;

function makeCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms.has(code));
  return code;
}

function roomView(room) {
  return {
    code: room.code,
    started: !!room.game,
    players: room.players.map((p) => ({
      name: p.name,
      color: p.color,
      connected: p.connected,
      host: p.id === room.hostId,
    })),
  };
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function broadcast(room, msg, except) {
  for (const p of room.players) {
    if (p.ws && p.ws !== except) send(p.ws, msg);
  }
}

function sendRoom(room) {
  for (const p of room.players) {
    send(p.ws, { t: 'room', ...roomView(room), you: p.color });
  }
}

function clearTimers(room) {
  if (room.autoTimer) clearTimeout(room.autoTimer);
  room.autoTimer = null;
}

function broadcastState(room, events) {
  if (!room.game) return;
  for (const p of room.players) {
    send(p.ws, { t: 'state', state: room.game, events: events || [] });
  }
}

function currentSeat(room) {
  if (!room.game) return null;
  return room.game.seats[room.game.turn] || null;
}

function scheduleAuto(room) {
  clearTimers(room);
  const game = room.game;
  if (!game || game.phase === 'over') return;
  const seat = currentSeat(room);
  if (!seat) return;
  const owner = room.players.find((p) => p.color === seat.color);
  const idle = !owner || !owner.connected;
  const auto = seat.auto || idle;
  if (!auto) return;

  const delay = 900 + Math.random() * 500;
  room.autoTimer = setTimeout(() => {
    room.autoTimer = null;
    if (!room.game || room.game.phase === 'over') return;
    if (room.game.phase === 'roll') {
      doRoll(room, seat.color, 1 + Math.floor(Math.random() * 6));
      scheduleAuto(room);
    } else if (room.game.phase === 'move') {
      const plan = chooseAutoPlan(room.game);
      if (plan) {
        const res = applyMove(room.game, plan.idx);
        broadcastState(room, res ? res.events : []);
      }
      scheduleAuto(room);
    }
  }, delay);
}

function doRoll(room, color, value) {
  const seat = currentSeat(room);
  if (!seat || seat.color !== color) return false;
  const res = rollDice(room.game, value);
  if (!res) return false;
  broadcastState(room, [{ t: 'roll', c: color, dice: value, pass: !!res.pass }]);
  return true;
}

function doMove(room, color, plane) {
  const seat = currentSeat(room);
  if (!seat || seat.color !== color) return false;
  const res = applyMove(room.game, plane);
  if (!res) return false;
  broadcastState(room, res.events);
  return true;
}

function joinRoom(ws, code, name) {
  const room = rooms.get(code);
  if (!room) {
    send(ws, { t: 'error', message: '房间不存在' });
    return;
  }
  if (room.game) {
    const seat = room.players.find((p) => !p.connected && p.name === name);
    if (!seat) {
      send(ws, { t: 'error', message: '对局已开始，无法加入' });
      return;
    }
    seat.ws = ws;
    seat.connected = true;
    if (room.game) {
      const s = room.game.seats.find((x) => x.color === seat.color);
      if (s) { s.connected = true; s.auto = false; }
    }
    ws.meta = { room: room.code, color: seat.color };
    sendRoom(room);
    broadcastState(room, []);
    scheduleAuto(room);
    return;
  }
  if (room.players.length >= 4) {
    send(ws, { t: 'error', message: '房间已满（最多四人）' });
    return;
  }
  const color = COLORS[room.players.length];
  const player = { id: ++seqId, name: name || color, color, ws, connected: true };
  room.players.push(player);
  if (!room.hostId) room.hostId = player.id;
  ws.meta = { room: room.code, color };
  sendRoom(room);
  broadcast(room, { t: 'toast', message: `${player.name} 加入房间` });
}

function createRoom(ws, name) {
  const code = makeCode();
  const room = {
    code,
    players: [],
    hostId: 0,
    game: null,
    autoTimer: null,
    emptySince: 0,
  };
  rooms.set(code, room);
  const player = { id: ++seqId, name: name || '指挥官', color: COLORS[0], ws, connected: true };
  room.players.push(player);
  room.hostId = player.id;
  ws.meta = { room: code, color: player.color };
  sendRoom(room);
}

function startGame(room, conn) {
  if (room.game) return;
  const player = room.players.find((p) => p.ws === conn);
  if (!player || player.id !== room.hostId) {
    send(conn, { t: 'error', message: '只有房主可以开始对局' });
    return;
  }
  if (room.players.length < 2) {
    send(conn, { t: 'error', message: '至少需要两名玩家（可用本地对战或托管补位）' });
    return;
  }
  const seats = room.players.map((p) => ({ name: p.name, connected: p.connected }));
  // 2 人局也要四人棋盘，其余阵营由系统托管补位
  while (seats.length < 4) {
    seats.push({ name: '系统托管', auto: true, connected: false });
  }
  room.game = createGame(seats);
  sendRoom(room);
  broadcast(room, { t: 'toast', message: '战斗开始' });
  broadcastState(room, [{ t: 'start' }]);
  scheduleAuto(room);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.meta = null;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const meta = ws.meta;
    const room = meta ? rooms.get(meta.room) : null;

    switch (msg.t) {
      case 'create':
        if (room) return;
        createRoom(ws, (msg.name || '').slice(0, 12));
        break;
      case 'join':
        if (room) return;
        joinRoom(ws, String(msg.code || '').trim(), (msg.name || '').slice(0, 12));
        break;
      case 'start':
        if (room) startGame(room, ws);
        break;
      case 'roll':
        if (room && room.game && room.game.phase === 'roll') {
          const seat = currentSeat(room);
          if (seat && seat.color === meta.color) {
            doRoll(room, meta.color, 1 + Math.floor(Math.random() * 6));
            scheduleAuto(room);
          }
        }
        break;
      case 'move':
        if (room && room.game && room.game.phase === 'move') {
          const seat = currentSeat(room);
          if (seat && seat.color === meta.color) {
            doMove(room, meta.color, Number(msg.plane));
            scheduleAuto(room);
          }
        }
        break;
      case 'leave':
        leaveRoom(ws);
        break;
      case 'ping':
        send(ws, { t: 'pong' });
        break;
      default:
        break;
    }
  });

  ws.on('close', () => {
    const meta = ws.meta;
    if (!meta) return;
    const room = rooms.get(meta.room);
    if (!room) return;
    const player = room.players.find((p) => p.ws === ws);
    if (!player) return;
    player.connected = false;
    player.ws = null;
    if (room.game) {
      const s = room.game.seats.find((x) => x.color === player.color);
      if (s) { s.connected = false; s.auto = true; }
      sendRoom(room);
      scheduleAuto(room);
    } else {
      room.players = room.players.filter((p) => p !== player);
      if (room.hostId === player.id) {
        room.hostId = room.players[0] ? room.players[0].id : 0;
      }
      if (!room.players.length) {
        rooms.delete(room.code);
      } else {
        sendRoom(room);
      }
    }
  });
});

function leaveRoom(ws) {
  const meta = ws.meta;
  if (!meta) return;
  const room = rooms.get(meta.room);
  if (!room) return;
  const player = room.players.find((p) => p.ws === ws);
  if (player) {
    if (room.game) {
      player.connected = false;
      player.ws = null;
      const s = room.game.seats.find((x) => x.color === player.color);
      if (s) { s.connected = false; s.auto = true; }
      sendRoom(room);
      scheduleAuto(room);
    } else {
      room.players = room.players.filter((p) => p !== player);
      if (room.hostId === player.id) room.hostId = room.players[0] ? room.players[0].id : 0;
      if (!room.players.length) rooms.delete(room.code); else sendRoom(room);
    }
  }
  ws.meta = null;
}

const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) { ws.terminate(); return; }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`[aero-ludo] server on http://0.0.0.0:${PORT}  (ws: /ws)`);
});

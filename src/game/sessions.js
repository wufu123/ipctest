import { createGame, rollDice, applyMove, COLORS } from '../../shared/rules.js';

/** 本地四人同屏轮流 */
export class LocalSession {
  constructor() {
    this.state = null;
    this.room = null;
    this.you = null;
    this.onRoom = null;
    this.onState = null;
    this.onError = null;
    this.onToast = null;
  }

  start(names) {
    const seats = names.map((n) => ({ name: n || '指挥官', auto: false }));
    while (seats.length < 2) seats.push({ name: '系统托管', auto: true });
    this.room = {
      code: '本地',
      started: true,
      players: seats.map((s, i) => ({
        name: s.name, color: COLORS[i], connected: true, host: i === 0,
      })),
    };
    this.state = createGame(seats);
    this.onRoom && this.onRoom(this.room, null);
    this.onState && this.onState(this.state, [{ t: 'start' }]);
  }

  roll() {
    if (!this.state || this.state.phase !== 'roll') return;
    const seat = this.state.seats[this.state.turn];
    const value = 1 + Math.floor(Math.random() * 6);
    const res = rollDice(this.state, value);
    if (res) {
      this.onState && this.onState(this.state, [{ t: 'roll', c: seat.color, dice: value, pass: !!res.pass }]);
    }
  }

  move(idx) {
    if (!this.state || this.state.phase !== 'move') return;
    const res = applyMove(this.state, idx);
    if (res) this.onState && this.onState(this.state, res.events);
  }
}

/** 联机（服务器权威） */
export class NetSession {
  constructor() {
    this.ws = null;
    this.ready = false;
    this.queue = [];
    this.onRoom = null;
    this.onState = null;
    this.onError = null;
    this.onToast = null;
    this.onClose = null;
    this.roomCode = null;
  }

  url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws`;
  }

  connect() {
    if (this.ws && this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.url());
      this.ws = ws;
      ws.onopen = () => {
        this.ready = true;
        settled = true;
        this.queue.forEach((m) => ws.send(m));
        this.queue = [];
        resolve();
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('无法连接联机服务器'));
        }
      };
      ws.onclose = () => {
        this.ready = false;
        if (!settled) {
          settled = true;
          reject(new Error('连接已断开'));
        }
        this.onClose && this.onClose();
      };
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'room') {
          this.roomCode = m.code;
          this.onRoom && this.onRoom(m, m.you);
        } else if (m.t === 'state') {
          this.onState && this.onState(m.state, m.events || []);
        } else if (m.t === 'error') {
          this.onError && this.onError(m.message);
        } else if (m.t === 'toast') {
          this.onToast && this.onToast(m.message);
        }
      };
    });
  }

  send(obj) {
    const raw = JSON.stringify(obj);
    if (this.ws && this.ready) this.ws.send(raw);
    else this.queue.push(raw);
  }

  create(name) {
    return this.connect().then(() => this.send({ t: 'create', name }));
  }

  join(code, name) {
    return this.connect().then(() => this.send({ t: 'join', code, name }));
  }

  start() { this.send({ t: 'start' }); }
  roll() { this.send({ t: 'roll' }); }
  move(idx) { this.send({ t: 'move', plane: idx }); }

  leave() {
    if (this.ws && this.ready) this.send({ t: 'leave' });
    this.close();
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
      this.ready = false;
    }
  }
}

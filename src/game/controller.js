import * as THREE from 'three';
import {
  PLANE_META, legalMoves, planMove, GOAL_POS,
} from '../../shared/rules.js';
import { CELL_TOP, planePoint } from '../scene/geometry.js';
import { LocalSession } from './sessions.js';

export class Game {
  constructor(world, hud) {
    this.world = world;
    this.hud = hud;
    this.session = null;
    this.mode = null;
    this.myColor = null;
    this.state = null;
    this.queue = [];
    this.pumping = false;
    this.busy = false;
    this.viewMode = 'follow';
    this.focus = null;
    this.legal = [];
    this.seatsReady = false;

    hud.onRoll = () => this.roll();
    hud.onFocusPiece = (color, idx, legal) => this.focusPiece(color, idx, legal);
    hud.onView = (mode) => this.setView(mode);
    hud.onExit = () => this.exit();
    hud.onAgain = () => this.exit();
    world.onPick = (color, idx) => this.tapPlane(color, idx);
  }

  /* ---------------- 对局启动 ---------------- */

  startLocal(playerName) {
    this.mode = 'local';
    this.myColor = null;
    this.reset();
    const names = [playerName || '指挥官', '副官·蓝', '副官·绿', '副官·黄'];
    const session = new LocalSession();
    this.bind(session);
    this.session = session;
    this.hud.setScreen('game');
    session.start(names);
  }

  attachNet(session, you) {
    this.mode = 'net';
    this.myColor = you;
    this.reset();
    this.session = session;
    this.bind(session);
  }

  bind(session) {
    session.onRoom = (room, you) => this.onRoom(room, you);
    session.onState = (state, events) => this.onState(state, events);
    session.onError = (msg) => this.hud.toast(msg);
    session.onToast = (msg) => this.hud.toast(msg);
    session.onClose = () => {
      if (this.mode === 'net' && this.state) this.hud.toast('连接已断开');
    };
  }

  reset() {
    this.state = null;
    this.queue = [];
    this.pumping = false;
    this.busy = false;
    this.focus = null;
    this.legal = [];
    this.seatsReady = false;
    this.viewMode = 'follow';
    this.hud.setView('follow');
    this.hud.hideResult();
    this.hud.setRollEnabled(false);
    this.world.clearHighlights();
  }

  onRoom(room, you) {
    if (you) this.myColor = you;
    if (!room.started) {
      this.hud.setRoom(room, you || this.myColor);
      this.hud.setScreen('lobby');
      this.hud.setRoomPill(`房间 ${room.code}`);
    } else {
      this.hud.setScreen('game');
      this.hud.setRoomPill(`房间 ${room.code}`);
    }
  }

  onState(state, events) {
    this.state = state;
    if (!this.seatsReady) {
      this.world.setSeats(state.seats.map((s) => ({ color: s.color, hex: PLANE_META[s.color].hex })));
      this.world.resetPositions();
      this.seatsReady = true;
      this.hud.setScreen('game');
    }
    if (events && events.length) this.queue.push(...events);
    this.refreshHud();
    this.pump();
  }

  /* ---------------- 事件动画 ---------------- */

  wait(ms) {
    return new Promise((r) => { setTimeout(r, ms); });
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    this.busy = true;
    this.hud.setRollEnabled(false);
    while (this.queue.length) {
      const ev = this.queue.shift();
      // eslint-disable-next-line no-await-in-loop
      await this.handleEvent(ev);
    }
    this.busy = false;
    this.pumping = false;
    this.afterQueue();
  }

  async handleEvent(ev) {
    switch (ev.t) {
      case 'start': {
        this.world.resetPositions();
        this.viewMode = 'map';
        this.hud.setView('map');
        this.world.setViewMode('map');
        await this.wait(1800);
        this.viewMode = 'follow';
        this.hud.setView('follow');
        const lead = this.defaultFocus();
        if (lead) this.setFocus(lead.color, lead.idx, true);
        break;
      }
      case 'roll': {
        this.hud.setDie(ev.dice, true);
        if (ev.pass) {
          this.hud.toast(`${PLANE_META[ev.c].short}方无子可动`);
        } else {
          this.hud.toast(`${PLANE_META[ev.c].short}方 掷出 ${ev.dice} 点`);
        }
        await this.wait(820);
        break;
      }
      case 'move':
        await this.playMove(ev);
        break;
      case 'capture':
        await this.playCapture(ev);
        break;
      case 'goal': {
        this.world.placeInstant(ev.c, ev.p, GOAL_POS);
        const p = this.world.getPlane(ev.c, ev.p);
        if (p) this.world.burst(p.group.position, 0xffe08a);
        await this.wait(260);
        break;
      }
      case 'win':
        await this.wait(500);
        break;
      case 'toast':
        this.hud.toast(ev.message || '');
        break;
      default:
        break;
    }
  }

  async playMove(ev) {
    const plane = this.world.getPlane(ev.c, ev.p);
    if (!plane) return;
    if (this.viewMode === 'follow') this.setFocus(ev.c, ev.p);
    this.world.setSelected(ev.c, ev.p);

    for (const seg of ev.segments) {
      const pts = seg.path.map((p) => {
        const pt = planePoint(ev.c, ev.p, p);
        const y = p < 0 ? 0.62 : 1.02;
        return new THREE.Vector3(pt.x, y, pt.z);
      });
      if (seg.mode === 'launch') {
        this.world.burst(pts[0], PLANE_META[ev.c].hex);
        // eslint-disable-next-line no-await-in-loop
        await this.world.moveAlong(plane, pts, { perCell: 0.26, arc: 1.6 });
      } else if (seg.mode === 'jump') {
        // eslint-disable-next-line no-await-in-loop
        await this.world.moveAlong(plane, pts, { perCell: 0.1, arc: 1.0 });
        this.world.burst(pts[pts.length - 1], 0xffe08a);
      } else if (seg.mode === 'fly') {
        // eslint-disable-next-line no-await-in-loop
        await this.world.moveAlong(plane, pts, { perCell: 0.045, arc: 3.4 });
        this.world.burst(pts[pts.length - 1], 0x9be7ff);
      } else {
        // eslint-disable-next-line no-await-in-loop
        await this.world.moveAlong(plane, pts, { perCell: 0.15 });
      }
      const last = seg.path[seg.path.length - 1];
      plane.pos = last;
      plane.groundY = last < 0 ? 0.2 : CELL_TOP + 0.04;
    }
  }

  async playCapture(ev) {
    const jobs = ev.targets.map((t) => {
      const vp = this.world.getPlane(t.color, t.idx);
      if (!vp) return Promise.resolve();
      const from = vp.group.position.clone();
      const to = this.world.pointFor(t.color, t.idx, -1);
      vp.pos = -1;
      vp.groundY = 0.2;
      this.world.burst(from, PLANE_META[t.color].hex);
      const startYaw = vp.group.rotation.y;
      return this.world.tween(700, (k) => {
        const e = k * k * (3 - 2 * k);
        vp.group.position.x = from.x + (to.x - from.x) * e;
        vp.group.position.z = from.z + (to.z - from.z) * e;
        vp.group.position.y = from.y + (to.y - from.y) * e + Math.sin(k * Math.PI) * 1.2;
        vp.group.rotation.y = startYaw + k * Math.PI * 2;
      });
    });
    this.hud.toast('击落！');
    await Promise.all(jobs);
  }

  afterQueue() {
    this.syncPlanes();
    this.refreshHud();
    if (this.viewMode === 'follow' && this.state) {
      const lead = this.defaultFocus();
      if (lead) this.setFocus(lead.color, lead.idx);
    }
    if (this.state && this.state.phase === 'over') {
      clearTimeout(this._resultTimer);
      this._resultTimer = setTimeout(() => {
        if (this.state && this.state.phase === 'over') this.hud.showResult(this.state, this.myColor);
      }, 500);
    }
  }

  syncPlanes() {
    if (!this.state) return;
    this.state.seats.forEach((seat) => {
      seat.planes.forEach((p, i) => {
        this.world.placeInstant(seat.color, i, p.pos);
      });
    });
  }

  /* ---------------- HUD ---------------- */

  activeColor() {
    if (!this.state) return null;
    const s = this.state.seats[this.state.turn];
    return s ? s.color : null;
  }

  isMyTurn() {
    if (!this.state) return false;
    if (this.mode === 'local') return true;
    return this.activeColor() === this.myColor;
  }

  playColor() {
    return this.mode === 'local' ? this.activeColor() : this.myColor;
  }

  refreshHud() {
    const st = this.state;
    if (!st) return;
    const active = this.activeColor();
    const mine = this.playColor();
    this.legal = st.phase === 'move' ? legalMoves(st) : [];

    this.hud.renderSeats(st, active);
    this.hud.renderPieces(st, mine, this.legal, this.focus && this.focus.color === mine ? this.focus.idx : null);

    if (mine) this.world.setPlayable(mine, this.legal);

    // 落点提示
    const pts = [];
    if (this.legal.length && mine) {
      this.legal.forEach((i) => {
        const plan = planMove(st, i);
        if (!plan) return;
        const pt = planePoint(mine, i, plan.to);
        pts.push({ x: pt.x, z: pt.z });
      });
    }
    this.world.showHighlights(pts);

    const myTurn = this.isMyTurn();
    const canRoll = !this.busy && myTurn && st.phase === 'roll';
    this.hud.setRollEnabled(canRoll);

    if (st.phase === 'over') {
      this.hud.setTurnHint('对局结束');
    } else if (st.phase === 'roll') {
      this.hud.setTurnHint(myTurn ? '轮到你了 · 投掷骰子' : `${PLANE_META[active].short}方 正在投掷…`);
    } else {
      this.hud.setTurnHint(myTurn ? '选择一架战机移动' : `${PLANE_META[active].short}方 正在调度…`);
    }

    const last = st.log[0];
    this.hud.setStatus(last ? `${PLANE_META[last.c].short}方 · ${last.text}` : '战斗准备');
  }

  /* ---------------- 交互 ---------------- */

  roll() {
    if (!this.state || this.busy || !this.isMyTurn() || this.state.phase !== 'roll') return;
    this.hud.setRollEnabled(false);
    this.session.roll();
  }

  canMove(idx) {
    return this.state && this.state.phase === 'move' && this.isMyTurn() && this.legal.includes(idx);
  }

  focusPiece(color, idx, legal) {
    if (legal && this.canMove(idx)) {
      this.setFocus(color, idx);
      if (this.viewMode !== 'map') {
        this.viewMode = 'follow';
        this.hud.setView('follow');
      }
      this.session.move(idx);
      return;
    }
    this.viewMode = 'piece';
    this.hud.setView('piece');
    this.setFocus(color, idx, true);
    this.refreshHud();
  }

  tapPlane(color, idx) {
    if (this.busy) return;
    if (color === this.playColor() && this.canMove(idx)) {
      this.session.move(idx);
      return;
    }
    this.focusPiece(color, idx);
  }

  setFocus(color, idx, hard) {
    this.focus = { color, idx };
    this.world.setSelected(color, idx);
    this.world.focus = { color, idx };
    if (hard || this.viewMode === 'piece') {
      this.world.setViewMode(this.viewMode === 'map' ? 'piece' : this.viewMode, color, idx);
      this.viewMode = this.viewMode === 'map' ? 'piece' : this.viewMode;
      this.hud.setView(this.viewMode);
    }
  }

  defaultFocus() {
    const st = this.state;
    if (!st) return null;
    const color = this.mode === 'local' ? this.activeColor() : (this.myColor || this.activeColor());
    const seat = st.seats.find((s) => s.color === color);
    if (!seat) return null;
    let best = 0;
    let bestPos = -3;
    seat.planes.forEach((p, i) => {
      const score = p.pos >= GOAL_POS ? -1 : p.pos;
      if (score > bestPos) { bestPos = score; best = i; }
    });
    return { color, idx: best };
  }

  setView(mode) {
    this.viewMode = mode;
    this.hud.setView(mode);
    const f = this.focus || this.defaultFocus();
    if (f) {
      this.world.focus = f;
      this.world.setViewMode(mode, f.color, f.idx);
    } else {
      this.world.setViewMode(mode);
    }
  }

  exit() {
    if (this.session && this.session.leave) this.session.leave();
    this.session = null;
    this.state = null;
    this.seatsReady = false;
    this.busy = false;
    this.queue = [];
    this.hud.hideResult();
    this.hud.setScreen('start');
    this.hud.setView('follow');
    this.world.clearHighlights();
    this.world.setPlayable(null, []);
    this.world.setViewMode('map');
  }
}

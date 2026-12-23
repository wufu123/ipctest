import { PLANE_META, GOAL_POS, homeCount, inBaseCount } from '../../shared/rules.js';

const PIPS = {
  1: [5],
  2: [1, 9],
  3: [1, 5, 9],
  4: [1, 3, 7, 9],
  5: [1, 3, 5, 7, 9],
  6: [1, 3, 4, 6, 7, 9],
};

const FACE_TRANSFORM = {
  1: 'translateZ(23px)',
  6: 'rotateY(180deg) translateZ(23px)',
  2: 'rotateY(90deg) translateZ(23px)',
  5: 'rotateY(-90deg) translateZ(23px)',
  3: 'rotateX(90deg) translateZ(23px)',
  4: 'rotateX(-90deg) translateZ(23px)',
};

const FACE_ROT = {
  1: 'rotateY(0deg)',
  6: 'rotateY(180deg)',
  2: 'rotateY(-90deg)',
  5: 'rotateY(90deg)',
  3: 'rotateX(-90deg)',
  4: 'rotateX(90deg)',
};

const $ = (id) => document.getElementById(id);

export function planeStatus(pos) {
  if (pos < 0) return '待命';
  if (pos >= GOAL_POS) return '已归航';
  if (pos >= 48) return `归航 ${pos - 47}/5`;
  return `航程 ${pos}`;
}

export class Hud {
  constructor(handlers) {
    this.handlers = handlers || {};
    this.die = $('die');
    this.buildDice();
    this.toastTimer = 0;

    $('btn-create').addEventListener('click', () => this.onCreate && this.onCreate(this.name()));
    $('btn-join').addEventListener('click', () => this.onJoin && this.onJoin($('inp-code').value.trim(), this.name()));
    $('btn-local').addEventListener('click', () => this.onLocal && this.onLocal());
    $('btn-start').addEventListener('click', () => this.onStart && this.onStart());
    $('btn-leave').addEventListener('click', () => this.onLeave && this.onLeave());
    $('btn-copy').addEventListener('click', () => this.onCopy && this.onCopy());
    $('btn-roll').addEventListener('click', () => this.onRoll && this.onRoll());
    $('btn-again').addEventListener('click', () => this.onAgain && this.onAgain());
    $('btn-exit').addEventListener('click', () => this.onExit && this.onExit());
    $('btn-rules').addEventListener('click', () => this.openRules());
    $('btn-rules-start').addEventListener('click', () => this.openRules());
    $('btn-rules-close').addEventListener('click', () => this.closeRules());

    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setView(btn.dataset.view);
        this.onView && this.onView(btn.dataset.view);
      });
    });

    $('inp-code').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
    });
  }

  name() {
    const v = $('inp-name').value.trim();
    return v || `指挥官${Math.floor(100 + Math.random() * 899)}`;
  }

  buildDice() {
    this.die.innerHTML = '';
    for (let v = 1; v <= 6; v += 1) {
      const face = document.createElement('div');
      face.className = 'die-face';
      face.style.transform = FACE_TRANSFORM[v];
      PIPS[v].forEach((cell) => {
        const i = document.createElement('i');
        i.style.gridArea = `${Math.ceil(cell / 3)} / ${((cell - 1) % 3) + 1}`;
        face.appendChild(i);
      });
      this.die.appendChild(face);
    }
    this.setDie(1, false);
  }

  setDie(v, animate = true) {
    const base = `rotateX(-18deg) rotateY(24deg)`;
    if (!animate) {
      this.die.style.transition = 'none';
      this.die.style.transform = `${base} ${FACE_ROT[v]}`;
      return;
    }
    const sx = 540 + Math.floor(Math.random() * 360);
    const sy = 540 + Math.floor(Math.random() * 360);
    this.die.style.transition = 'transform 0.36s linear';
    this.die.style.transform = `rotateX(${sx}deg) rotateY(${sy}deg)`;
    clearTimeout(this.dieTimer);
    this.dieTimer = setTimeout(() => {
      this.die.style.transition = 'transform 0.55s cubic-bezier(0.2, 0.9, 0.25, 1)';
      this.die.style.transform = `${base} ${FACE_ROT[v]}`;
    }, 360);
  }

  setScreen(name) {
    $('screen-start').classList.toggle('hidden', name !== 'start');
    $('screen-lobby').classList.toggle('hidden', name !== 'lobby');
    $('hud').classList.toggle('hidden', name !== 'game');
  }

  openRules() { $('overlay-rules').classList.remove('hidden'); }
  closeRules() { $('overlay-rules').classList.add('hidden'); }

  setRoom(room, you) {
    $('lobby-code').textContent = room.code;
    const list = $('lobby-players');
    list.innerHTML = '';
    room.players.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'lobby-row';
      const meta = PLANE_META[p.color];
      row.innerHTML = `<span class="dot" style="background:${meta.css}">${meta.short}</span>
        <span>${escapeHtml(p.name)}</span>
        ${p.host ? '<span class="host-tag">房主</span>' : ''}
        ${p.connected ? '' : '<span class="host-tag" style="color:#8fa6b8">离线</span>'}`;
      list.appendChild(row);
    });
    for (let i = room.players.length; i < 4; i += 1) {
      const row = document.createElement('div');
      row.className = 'lobby-row empty';
      row.innerHTML = '<span class="dot" style="background:#3a4653"></span><span>等待加入…</span>';
      list.appendChild(row);
    }
    this.you = you;
    this.room = room;
  }

  setRoomPill(text) {
    $('roompill').textContent = text;
  }

  setStatus(text) {
    $('status-text').textContent = text;
  }

  setTurnHint(text) {
    $('turnhint').textContent = text;
  }

  setRollEnabled(enabled, label = '投 掷') {
    const btn = $('btn-roll');
    btn.disabled = !enabled;
    btn.textContent = label;
  }

  setView(mode) {
    document.querySelectorAll('.view-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === mode);
    });
  }

  renderSeats(state, activeColor) {
    const box = $('seats');
    box.innerHTML = '';
    state.seats.forEach((seat) => {
      const meta = PLANE_META[seat.color];
      const card = document.createElement('div');
      card.className = 'seat-card';
      if (seat.color === activeColor && state.phase !== 'over') card.classList.add('active');
      if (!seat.connected) card.classList.add('off');
      const done = homeCount(seat);
      card.innerHTML = `<span class="dot" style="background:${meta.css}">${meta.short}</span>
        <span class="nm">${escapeHtml(seat.name)}</span>
        <span class="home">${done}/4</span>`;
      box.appendChild(card);
    });
  }

  renderPieces(state, color, legal, focused) {
    const bar = $('piecebar');
    bar.innerHTML = '';
    const seat = state.seats.find((s) => s.color === color);
    if (!seat) return;
    seat.planes.forEach((plane, i) => {
      const chip = document.createElement('button');
      chip.className = 'piece-chip';
      if (legal.includes(i)) chip.classList.add('legal');
      if (plane.pos >= GOAL_POS) chip.classList.add('done');
      if (focused === i) chip.classList.add('focused');
      chip.innerHTML = `<div class="no">${i + 1}号机</div><div class="st">${planeStatus(plane.pos)}</div>`;
      chip.addEventListener('click', () => {
        this.onFocusPiece && this.onFocusPiece(color, i, legal.includes(i));
      });      bar.appendChild(chip);
    });
  }

  toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  showResult(state, you) {
    const winner = state.winner;
    const meta = winner ? PLANE_META[winner] : null;
    $('result-title').textContent = winner === you ? '胜利' : (meta ? `${meta.label} 获胜` : '对局结束');
    const body = $('result-body');
    const rows = state.seats
      .map((s) => ({ s, n: homeCount(s), b: inBaseCount(s) }))
      .sort((a, b) => b.n - a.n);
    body.innerHTML = rows.map((r, i) => `<div class="rank-row">
        <span>${i + 1}. ${PLANE_META[r.s.color].label}</span>
        <span>归航 ${r.n}/4</span>
      </div>`).join('');
    $('overlay-result').classList.remove('hidden');
  }

  hideResult() {
    $('overlay-result').classList.add('hidden');
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

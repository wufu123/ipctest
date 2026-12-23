/**
 * 飞行棋规则引擎（前后端共用，纯数据 + 纯函数）
 * 位置编码 pos:
 *   -1        机库（未起飞）
 *   0..47     外圈跑道（相对自己的起点）
 *   48..52    归航跑道（斜向指挥中心）
 *   53        抵达指挥中心（完成）
 */

export const COLORS = ['red', 'blue', 'green', 'yellow'];

export const PLANE_META = {
  red: { label: '赤焰中队', short: '赤', hex: 0xff5a4d, css: '#ff5a4d' },
  blue: { label: '苍蓝中队', short: '蓝', hex: 0x4a9cff, css: '#4a9cff' },
  green: { label: '翠羽中队', short: '绿', hex: 0x39d98a, css: '#39d98a' },
  yellow: { label: '金戈中队', short: '黄', hex: 0xffc94a, css: '#ffc94a' },
};

export const TRACK_LEN = 48;
export const LANE_LEN = 5;
export const GOAL_POS = TRACK_LEN + LANE_LEN; // 53
export const PLANES_PER_PLAYER = 4;

/** 每个玩家在外圈上的起点（绝对格号） */
export const START_INDEX = { red: 1, blue: 13, green: 25, yellow: 37 };

/** 跳跃格（相对自己的位置，+4 格） */
export const JUMP_CELLS = [4, 20];
/** 航线格（相对自己的位置，+12 格飞越） */
export const FLY_CELL = 26;

export function absCell(color, pos) {
  return (START_INDEX[color] + pos) % TRACK_LEN;
}

export function createGame(seats) {
  return {
    phase: 'roll',
    turn: 0,
    dice: 0,
    winner: null,
    seq: 0,
    log: [],
    seats: seats.map((s, i) => ({
      color: COLORS[i],
      name: (s && s.name) || PLANE_META[COLORS[i]].short + '方',
      auto: !!(s && s.auto),
      connected: !(s && s.connected === false),
      planes: Array.from({ length: PLANES_PER_PLAYER }, () => ({ pos: -1 })),
    })),
  };
}

export function seatOf(state, color) {
  return state.seats.find((s) => s.color === color) || null;
}

export function homeCount(seat) {
  return seat.planes.filter((p) => p.pos === GOAL_POS).length;
}

export function inBaseCount(seat) {
  return seat.planes.filter((p) => p.pos === -1).length;
}

function pushLog(state, color, text) {
  state.log.unshift({ c: color, text, seq: state.seq });
  if (state.log.length > 32) state.log.pop();
}

function canMove(plane, dice) {
  if (plane.pos === GOAL_POS) return false;
  if (plane.pos < 0) return dice === 6;
  return plane.pos + dice <= GOAL_POS;
}

function optionsFor(state) {
  const seat = state.seats[state.turn];
  if (!seat) return [];
  const out = [];
  seat.planes.forEach((p, i) => {
    if (canMove(p, state.dice)) out.push(i);
  });
  return out;
}

export function legalMoves(state) {
  if (state.phase !== 'move') return [];
  return optionsFor(state);
}

/** 计算一次移动的完整过程（含跳跃 / 航线 / 撞击），不修改状态 */
export function planMove(state, idx) {
  if (state.phase !== 'move') return null;
  const seat = state.seats[state.turn];
  if (!seat) return null;
  const plane = seat.planes[idx];
  if (!plane || !canMove(plane, state.dice)) return null;

  const color = seat.color;
  const from = plane.pos;
  const segments = [];
  let pos = from;

  if (from < 0) {
    segments.push({ mode: 'launch', path: [-1, 0] });
    pos = 0;
  } else {
    const walk = [from];
    for (let p = from + 1; p <= from + state.dice; p += 1) walk.push(p);
    segments.push({ mode: 'walk', path: walk });
    pos = from + state.dice;
  }

  if (pos < TRACK_LEN) {
    if (JUMP_CELLS.includes(pos)) {
      segments.push({ mode: 'jump', path: [pos, pos + 4] });
      pos += 4;
    } else if (pos === FLY_CELL) {
      segments.push({ mode: 'fly', path: [pos, pos + 12] });
      pos += 12;
    }
  }

  const captures = [];
  if (pos >= 0 && pos < TRACK_LEN) {
    const target = absCell(color, pos);
    for (const s of state.seats) {
      if (s.color === color) continue;
      s.planes.forEach((p, i) => {
        if (p.pos >= 0 && p.pos < TRACK_LEN && absCell(s.color, p.pos) === target) {
          captures.push({ color: s.color, idx: i });
        }
      });
    }
  }

  return {
    color,
    idx,
    from,
    to: pos,
    segments,
    captures,
    finished: pos === GOAL_POS,
  };
}

function advanceTurn(state) {
  state.dice = 0;
  state.phase = 'roll';
  state.turn = (state.turn + 1) % state.seats.length;
}

export function rollDice(state, value) {
  if (state.phase !== 'roll') return null;
  const seat = state.seats[state.turn];
  state.dice = value;
  state.seq += 1;
  pushLog(state, seat.color, `投出 ${value} 点`);
  const options = optionsFor(state);
  if (!options.length) {
    pushLog(state, seat.color, '没有可行动的棋子，轮空');
    advanceTurn(state);
    return { dice: value, options: [], pass: true };
  }
  state.phase = 'move';
  return { dice: value, options };
}

export function applyMove(state, idx) {
  if (state.phase !== 'move') return null;
  const plan = planMove(state, idx);
  if (!plan) return null;

  const seat = state.seats[state.turn];
  seat.planes[idx].pos = plan.to;

  for (const cap of plan.captures) {
    const victimSeat = seatOf(state, cap.color);
    if (victimSeat) victimSeat.planes[cap.idx].pos = -1;
  }

  const events = [{ t: 'move', c: plan.color, p: idx, segments: plan.segments }];
  if (plan.captures.length) {
    events.push({ t: 'capture', c: plan.color, p: idx, targets: plan.captures });
    const names = plan.captures.map((c) => `${PLANE_META[c.color].short}${c.idx + 1}号`).join('、');
    pushLog(state, plan.color, `击落 ${names}`);
  }
  if (plan.segments.some((s) => s.mode === 'jump')) {
    pushLog(state, plan.color, `${PLANE_META[plan.color].short}${idx + 1}号 借跑道跳跃`);
  }
  if (plan.segments.some((s) => s.mode === 'fly')) {
    pushLog(state, plan.color, `${PLANE_META[plan.color].short}${idx + 1}号 沿航线长途飞行`);
  }
  if (plan.finished) {
    events.push({ t: 'goal', c: plan.color, p: idx });
    pushLog(state, plan.color, `${PLANE_META[plan.color].short}${idx + 1}号 抵达指挥中心`);
  }

  state.seq += 1;

  if (seat.planes.every((p) => p.pos === GOAL_POS)) {
    state.phase = 'over';
    state.winner = seat.color;
    state.dice = 0;
    pushLog(state, seat.color, '四机全部归航，取得胜利！');
    events.push({ t: 'win', c: seat.color });
    return { plan, events };
  }

  if (state.dice === 6) {
    state.phase = 'roll';
    state.dice = 0;
    pushLog(state, plan.color, '掷出 6 点，再来一次');
  } else {
    advanceTurn(state);
  }

  return { plan, events };
}

/** 托管 / 断线时的自动决策 */
export function chooseAutoPlan(state) {
  const options = legalMoves(state);
  if (!options.length) return null;
  let best = null;
  let bestScore = -1;
  for (const idx of options) {
    const plan = planMove(state, idx);
    if (!plan) continue;
    let score = plan.to;
    if (plan.from < 0) score += 24;
    score += plan.captures.length * 120;
    if (plan.finished) score += 60;
    if (plan.segments.some((s) => s.mode === 'fly')) score += 30;
    if (score > bestScore) {
      bestScore = score;
      best = plan;
    }
  }
  return best;
}

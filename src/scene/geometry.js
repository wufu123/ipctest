/** 棋盘几何数据（网格坐标 0..14，中心 7） */

export const SIZE = 15;
export const HALF = 7;
export const CELL = 1;

export function wx(gx) { return gx - HALF; }
export function wz(gy) { return gy - HALF; }

/** 外圈跑道 48 格（顺时针） */
export const TRACK_CELLS = (() => {
  const cells = [];
  for (let x = 1; x <= 13; x += 1) cells.push([x, 1]); // 0..12
  for (let y = 2; y <= 13; y += 1) cells.push([13, y]); // 13..24
  for (let x = 12; x >= 1; x -= 1) cells.push([x, 13]); // 25..36
  for (let y = 12; y >= 2; y -= 1) cells.push([1, y]); // 37..47
  return cells;
})();

export const START_INDEX = { red: 1, blue: 13, green: 25, yellow: 37 };

/** 进入归航跑道的拐角格 */
export const ENTRY_CELLS = { red: [1, 1], blue: [13, 1], green: [13, 13], yellow: [1, 13] };

/** 归航跑道（每色 5 格，斜向指挥中心） */
export const LANE_CELLS = {
  red: [[2, 2], [3, 3], [4, 4], [5, 5], [6, 6]],
  blue: [[12, 2], [11, 3], [10, 4], [9, 5], [8, 6]],
  green: [[12, 12], [11, 11], [10, 10], [9, 9], [8, 8]],
  yellow: [[2, 12], [3, 11], [4, 10], [5, 9], [6, 8]],
};

/** 四角野战机场（世界坐标） */
export const BASE_ANCHOR = {
  red: [-9.6, -9.6],
  blue: [9.6, -9.6],
  green: [9.6, 9.6],
  yellow: [-9.6, 9.6],
};

/** 起降跑道方向（从机场指向棋盘角） */
export const BASE_DIR = {
  red: [1, 1],
  blue: [-1, 1],
  green: [-1, -1],
  yellow: [1, -1],
};

export const BOARD_TOP = 0.52;
export const CELL_TOP = 0.64;
export const HOVER_Y = 1.02;

export function trackPoint(cellIndex) {
  const [x, y] = TRACK_CELLS[((cellIndex % 48) + 48) % 48];
  return { x: wx(x), z: wz(y) };
}

export function lanePoint(color, i) {
  const [x, y] = LANE_CELLS[color][i];
  return { x: wx(x), z: wz(y) };
}

export function goalPoint(color, planeIndex) {
  const baseAngle = { red: -2.356, blue: -0.785, green: 0.785, yellow: 2.356 }[color];
  const a = baseAngle + (planeIndex - 1.5) * 0.34;
  const r = 0.5 + planeIndex * 0.12;
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
}

export function basePoint(color, planeIndex) {
  const [bx, bz] = BASE_ANCHOR[color];
  const [dx, dz] = BASE_DIR[color];
  const fx = dx * Math.SQRT1_2;
  const fz = dz * Math.SQRT1_2;
  const lx = fz;
  const lz = -fx;
  const side = planeIndex % 2 === 0 ? -1 : 1;
  const row = planeIndex < 2 ? -1 : 1;
  const lat = side * 0.85;
  const fwd = row * 0.85;
  return { x: bx + lx * lat + fx * fwd, z: bz + lz * lat + fz * fwd };
}

export function baseYaw(color) {
  const [dx, dz] = BASE_DIR[color];
  return Math.atan2(dx, dz);
}

export function planePoint(color, planeIndex, pos) {
  if (pos < 0) return basePoint(color, planeIndex);
  if (pos >= 48 && pos <= 52) return lanePoint(color, pos - 48);
  if (pos >= 53) return goalPoint(color, planeIndex);
  return trackPoint(START_INDEX[color] + pos);
}

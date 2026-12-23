import * as THREE from 'three';
import { PLANE_META, JUMP_CELLS, FLY_CELL, START_INDEX } from '../../shared/rules.js';
import {
  TRACK_CELLS, LANE_CELLS, BASE_ANCHOR, BASE_DIR, CELL_TOP,
  wx, wz, baseYaw, basePoint,
} from './geometry.js';

function platformTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#343a41';
  ctx.fillRect(0, 0, 512, 512);
  // 混凝土噪点
  for (let i = 0; i < 9000; i += 1) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const a = Math.random() * 0.1;
    ctx.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a * 1.6})`;
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = 'rgba(120,150,175,0.16)';
  ctx.lineWidth = 2;
  for (let i = 1; i < 8; i += 1) {
    const p = (i / 8) * 512;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(230,180,90,0.35)';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 496, 496);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 1);
  return tex;
}

function cellMaterial(color, emissive) {
  return new THREE.MeshStandardMaterial({
    color,
    emissive,
    emissiveIntensity: 0.85,
    roughness: 0.45,
    metalness: 0.35,
  });
}

export function buildBoard(scene) {
  const group = new THREE.Group();
  scene.add(group);

  // 台体
  const tex = platformTexture();
  const platMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.25 });
  const plat = new THREE.Mesh(new THREE.BoxGeometry(15.4, 0.5, 15.4), platMat);
  plat.position.y = 0.25;
  plat.receiveShadow = true;
  plat.castShadow = true;
  group.add(plat);

  // 边缘灯带
  const edgeMat = new THREE.MeshStandardMaterial({
    color: 0x21313d, emissive: 0x2f6f8a, emissiveIntensity: 1.2, roughness: 0.4, metalness: 0.6,
  });
  const edgeGeo = new THREE.BoxGeometry(15.7, 0.1, 0.12);
  const off = 7.72;
  [[0, off, 0], [0, -off, 0]].forEach(([x, z]) => {
    const m = new THREE.Mesh(edgeGeo, edgeMat);
    m.position.set(x, 0.5, z);
    group.add(m);
  });
  const edgeGeo2 = new THREE.BoxGeometry(0.12, 0.1, 15.7);
  [[off, 0], [-off, 0]].forEach(([x, z]) => {
    const m = new THREE.Mesh(edgeGeo2, edgeMat);
    m.position.set(x, 0.5, z);
    group.add(m);
  });

  // 外圈跑道
  const baseCellGeo = new THREE.BoxGeometry(0.9, 0.14, 0.9);
  const neutralMat = new THREE.MeshStandardMaterial({
    color: 0x4d5866, roughness: 0.55, metalness: 0.4,
  });
  const cellIndex = new Map(); // 绝对格号 -> { type, color }
  Object.keys(START_INDEX).forEach((color) => {
    const s = START_INDEX[color];
    cellIndex.set(s, { type: 'start', color });
    JUMP_CELLS.forEach((j) => cellIndex.set((s + j) % 48, { type: 'jump', color }));
    cellIndex.set((s + FLY_CELL) % 48, { type: 'fly', color });
  });

  const trackGroup = new THREE.Group();
  const markers = [];
  TRACK_CELLS.forEach(([gx, gy], i) => {
    const info = cellIndex.get(i);
    let mat = neutralMat;
    if (info) {
      const hex = PLANE_META[info.color].hex;
      mat = cellMaterial(hex, hex);
      mat.emissiveIntensity = info.type === 'jump' ? 1.5 : 1.0;
    }
    const cell = new THREE.Mesh(baseCellGeo, mat);
    cell.position.set(wx(gx), 0.57, wz(gy));
    cell.receiveShadow = true;
    cell.userData = { kind: 'track', index: i, info };
    trackGroup.add(cell);

    if (info && info.type !== 'start') {
      const ringMat = new THREE.MeshBasicMaterial({
        color: PLANE_META[info.color].hex, transparent: true, opacity: 0.4,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.46, 24), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(wx(gx), 0.66, wz(gy));
      trackGroup.add(ring);
      markers.push({ mesh: ring, phase: Math.random() * 6.28, type: info.type });
    }
    if (info && info.type === 'start') {
      const beamMat = new THREE.MeshBasicMaterial({
        color: PLANE_META[info.color].hex, transparent: true, opacity: 0.28,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 2.4, 16, 1, true), beamMat);
      beam.position.set(wx(gx), 1.75, wz(gy));
      trackGroup.add(beam);
      markers.push({ mesh: beam, phase: 0, type: 'start' });
    }
  });
  group.add(trackGroup);

  // 归航跑道（斜向）
  const laneGroup = new THREE.Group();
  const laneMats = {};
  Object.keys(LANE_CELLS).forEach((color) => {
    const hex = PLANE_META[color].hex;
    const mat = cellMaterial(hex, hex);
    mat.emissiveIntensity = 0.85;
    laneMats[color] = mat;
    LANE_CELLS[color].forEach(([gx, gy], i) => {
      const seg = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.12, 0.96), mat);
      seg.position.set(wx(gx), 0.56 + i * 0.004, wz(gy));
      seg.rotation.y = Math.PI / 4;
      seg.receiveShadow = true;
      laneGroup.add(seg);
    });
  });
  group.add(laneGroup);

  // 中央指挥中心
  const centerMat = new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.4, metalness: 0.6 });
  const center = new THREE.Mesh(new THREE.CylinderGeometry(2.25, 2.4, 0.34, 32), centerMat);
  center.position.y = 0.67;
  center.receiveShadow = true;
  group.add(center);

  const goalRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.35, 0.06, 8, 48),
    new THREE.MeshBasicMaterial({ color: 0x8fd7ff, transparent: true, opacity: 0.75 }),
  );
  goalRing.rotation.x = -Math.PI / 2;
  goalRing.position.y = 0.86;
  group.add(goalRing);

  const padGroup = new THREE.Group();
  Object.keys(LANE_CELLS).forEach((color) => {
    const a = { red: Math.PI * 1.25, blue: Math.PI * 1.75, green: Math.PI * 0.25, yellow: Math.PI * 0.75 }[color];
    const pad = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 24),
      new THREE.MeshBasicMaterial({ color: PLANE_META[color].hex, transparent: true, opacity: 0.22, side: THREE.DoubleSide }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(Math.cos(a) * 1.72, 0.85, Math.sin(a) * 1.72);
    padGroup.add(pad);
  });
  group.add(padGroup);

  // 雷达 / 指挥塔
  const radar = new THREE.Group();
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x5b646c, metalness: 0.75, roughness: 0.32 });
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.13, 1.15, 8), mastMat);
  mast.position.y = 0.58;
  radar.add(mast);
  const hubBall = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), mastMat);
  hubBall.position.y = 1.18;
  radar.add(hubBall);
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.34, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({
      color: 0x2a3f4d, metalness: 0.9, roughness: 0.15, emissive: 0x123a4a, emissiveIntensity: 1.2,
    }),
  );
  dome.position.y = 1.2;
  radar.add(dome);
  const antenna = new THREE.Mesh(
    new THREE.BoxGeometry(1.5, 0.035, 0.06),
    new THREE.MeshStandardMaterial({ color: 0x8a949c, metalness: 0.9, roughness: 0.3 }),
  );
  antenna.position.y = 1.34;
  radar.add(antenna);
  const tip = new THREE.Mesh(
    new THREE.SphereGeometry(0.05, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xff5a4d }),
  );
  tip.position.set(0.74, 1.34, 0);
  radar.add(tip);
  radar.position.y = 0.85;
  group.add(radar);

  const core = new THREE.Mesh(
    new THREE.CircleGeometry(0.55, 28),
    new THREE.MeshBasicMaterial({ color: 0x4fc7e8, transparent: true, opacity: 0.5 }),
  );
  core.rotation.x = -Math.PI / 2;
  core.position.y = 0.87;
  group.add(core);

  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.12, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0xffe2a8, emissive: 0xffb347, emissiveIntensity: 3 }),
  );
  beacon.position.set(0, 2.15, 0);
  group.add(beacon);
  const beaconLight = new THREE.PointLight(0xffb347, 12, 9, 2);
  beaconLight.position.set(0, 2.2, 0);
  group.add(beaconLight);

  // 四角机场
  const baseGroup = new THREE.Group();
  Object.keys(BASE_ANCHOR).forEach((color) => {
    const [bx, bz] = BASE_ANCHOR[color];
    const hex = PLANE_META[color].hex;
    const yaw = baseYaw(color);

    const apron = new THREE.Mesh(
      new THREE.CylinderGeometry(2.55, 2.7, 0.16, 32),
      new THREE.MeshStandardMaterial({ color: 0x3b4249, roughness: 0.85, metalness: 0.25 }),
    );
    apron.position.set(bx, 0.08, bz);
    apron.receiveShadow = true;
    baseGroup.add(apron);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(2.5, 0.07, 6, 40),
      new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.9 }),
    );
    rim.rotation.x = -Math.PI / 2;
    rim.position.set(bx, 0.2, bz);
    baseGroup.add(rim);

    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(2.35, 32),
      new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.09, side: THREE.DoubleSide }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(bx, 0.18, bz);
    baseGroup.add(glow);

    // 停机位
    for (let i = 0; i < 4; i += 1) {
      const p = basePoint(color, i);
      const spot = new THREE.Mesh(
        new THREE.RingGeometry(0.34, 0.42, 20),
        new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
      );
      spot.rotation.x = -Math.PI / 2;
      spot.position.set(p.x, 0.185, p.z);
      baseGroup.add(spot);
    }

    // 跑道：从机场指向棋盘拐角
    const [dx, dz] = BASE_DIR[color];
    const runLen = 3.4;
    const run = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.07, runLen),
      new THREE.MeshStandardMaterial({ color: 0x2c3238, roughness: 0.9 }),
    );
    run.position.set(bx + dx * 2.4, 0.06, bz + dz * 2.4);
    run.rotation.y = yaw;
    baseGroup.add(run);

    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.02, runLen * 0.7),
      new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.55 }),
    );
    stripe.position.set(bx + dx * 2.4, 0.1, bz + dz * 2.4);
    stripe.rotation.y = yaw;
    baseGroup.add(stripe);

    // 旗杆
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, 1.6, 6),
      new THREE.MeshStandardMaterial({ color: 0x8a929a, metalness: 0.6, roughness: 0.4 }),
    );
    pole.position.set(bx - dx * 2.1, 0.9, bz - dz * 2.1);
    baseGroup.add(pole);
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(0.5, 0.3),
      new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide }),
    );
    flag.position.set(bx - dx * 2.1 + 0.25 * (dz === 0 ? 0 : 1), 1.55, bz - dz * 2.1);
    flag.rotation.y = yaw;
    baseGroup.add(flag);
  });
  group.add(baseGroup);

  // 目标高亮环池
  const highlights = [];
  const hlGeo = new THREE.RingGeometry(0.36, 0.48, 24);
  for (let i = 0; i < 6; i += 1) {
    const m = new THREE.Mesh(hlGeo, new THREE.MeshBasicMaterial({
      color: 0xfff2b0, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false,
    }));
    m.rotation.x = -Math.PI / 2;
    m.visible = false;
    group.add(m);
    highlights.push(m);
  }

  const update = (dt, t) => {
    radar.rotation.y += dt * 0.8;
    beaconLight.intensity = 8 + Math.sin(t * 3.4) * 5;
    markers.forEach((m) => {
      if (m.type === 'jump') {
        m.mesh.material.opacity = 0.28 + Math.sin(t * 3 + m.phase) * 0.22;
        m.mesh.rotation.z += dt * 0.7;
      } else if (m.type === 'fly') {
        m.mesh.material.opacity = 0.35 + Math.sin(t * 2 + m.phase) * 0.2;
      } else {
        m.mesh.material.opacity = 0.16 + Math.sin(t * 1.6 + m.phase) * 0.09;
      }
    });
  };

  return {
    group,
    update,
    highlights,
    setHighlights(points) {
      highlights.forEach((h, i) => {
        if (i < points.length) {
          h.visible = true;
          h.position.set(points[i].x, CELL_TOP + 0.03, points[i].z);
          h.userData.active = true;
        } else {
          h.visible = false;
        }
      });
    },
    pulseHighlights(t) {
      highlights.forEach((h) => {
        if (h.visible) h.material.opacity = 0.35 + Math.sin(t * 4) * 0.3;
      });
    },
  };
}

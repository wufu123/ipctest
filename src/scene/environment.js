import * as THREE from 'three';
import { BASE_ANCHOR } from './geometry.js';

/* ---------------- 工具 ---------------- */

function mulberry32(a) {
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20260101);

function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function vnoise(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}
function fbm(x, y, oct = 4) {
  let amp = 0.5;
  let f = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < oct; i += 1) {
    sum += amp * vnoise(x * f, y * f);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}
function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/* ---------------- 河流曲线 ---------------- */

const RIVER_POINTS = [
  [-36, -26], [-26, -20], [-18, -16.6], [-10.5, -15.2], [-2, -16.4],
  [5.5, -15.0], [12.5, -15.8], [20, -18.5], [30, -24],
].map(([x, z]) => new THREE.Vector3(x, 0, z));

export const riverCurve = new THREE.CatmullRomCurve3(RIVER_POINTS, false, 'catmullrom', 0.4);
const RIVER_SAMPLES = riverCurve.getPoints(220);

function distToRiver(x, z) {
  let best = 1e9;
  for (let i = 0; i < RIVER_SAMPLES.length; i += 1) {
    const p = RIVER_SAMPLES[i];
    const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/* ---------------- 地形高度 ---------------- */

export function terrainHeight(x, z) {
  const r = Math.hypot(x, z);
  const flat = smoothstep(10.5, 16.5, r);
  let h = (fbm(x * 0.075 + 11, z * 0.075 - 4) - 0.5) * 3.4 * flat
    + (fbm(x * 0.26 + 3, z * 0.26 + 7) - 0.5) * 0.9 * flat;
  const mountain = smoothstep(16, 31, r);
  h += mountain * (2 + fbm(x * 0.055 + 2, z * 0.055 + 9, 5) * 15);
  h -= mountain * 0.6;
  return h;
}

function carveRiver(x, z) {
  const d = distToRiver(x, z);
  if (d > 6) return 0;
  return -2.1 * (1 - smoothstep(1.8, 6, d));
}

/* ---------------- 天空 ---------------- */

function buildSky(scene) {
  const geo = new THREE.SphereGeometry(180, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x080f1c) },
      midColor: { value: new THREE.Color(0x27435c) },
      bottomColor: { value: new THREE.Color(0xd88a52) },
      sunDir: { value: new THREE.Vector3(-0.55, 0.18, 0.8).normalize() },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 topColor; uniform vec3 midColor; uniform vec3 bottomColor; uniform vec3 sunDir;
      varying vec3 vPos;
      void main() {
        float h = clamp(vPos.y * 1.15 + 0.06, -1.0, 1.0);
        vec3 col = mix(bottomColor, midColor, smoothstep(-0.02, 0.32, h));
        col = mix(col, topColor, smoothstep(0.28, 0.95, h));
        float d = max(dot(vPos, sunDir), 0.0);
        col += vec3(1.0, 0.66, 0.34) * pow(d, 16.0) * 0.85;
        col += vec3(1.0, 0.82, 0.6) * pow(d, 220.0) * 1.2;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.frustumCulled = false;
  scene.add(sky);
  return sky;
}

/* ---------------- 地形 ---------------- */

function buildTerrain(scene) {
  const SEG = 110;
  const SIZE_XZ = 74;
  const geo = new THREE.PlaneGeometry(SIZE_XZ, SIZE_XZ, SEG, SEG);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cRock = new THREE.Color(0x7a7365);
  const cSnow = new THREE.Color(0xe6edf2);
  const cGrass = new THREE.Color(0x4f5c35);
  const cDirt = new THREE.Color(0x665a45);
  const cSand = new THREE.Color(0x8a7a58);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    let h = terrainHeight(x, z) + carveRiver(x, z);
    pos.setY(i, h);
    const r = Math.hypot(x, z);
    const n = fbm(x * 0.4 + 20, z * 0.4 - 8, 3);
    tmp.copy(cDirt).lerp(cGrass, smoothstep(0.35, 0.75, n));
    if (r > 9) tmp.lerp(cSand, smoothstep(0.55, 0.85, fbm(x * 0.2 - 4, z * 0.2 + 2, 3)) * 0.45);
    if (h > 2.2) tmp.lerp(cRock, smoothstep(2.2, 6.5, h));
    if (h > 9) tmp.lerp(cSnow, smoothstep(9, 13, h));
    const dr = distToRiver(x, z);
    if (dr < 4.2) tmp.lerp(cSand, (1 - dr / 4.2) * 0.7);
    const shade = 0.86 + n * 0.22;
    colors[i * 3] = tmp.r * shade;
    colors[i * 3 + 1] = tmp.g * shade;
    colors[i * 3 + 2] = tmp.b * shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.96,
    metalness: 0.02,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  scene.add(mesh);

  // 地平线雾幕，遮住地形边缘
  const ringGeo = new THREE.RingGeometry(30, 46, 64, 1);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x1b2a36, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = -0.4;
  scene.add(ring);

  return mesh;
}

/* ---------------- 河流 ---------------- */

function waterTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 512;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#1d5570');
  grad.addColorStop(0.5, '#0f3d55');
  grad.addColorStop(1, '#1d5570');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 512);
  for (let i = 0; i < 90; i += 1) {
    const x = Math.random() * 128;
    const y = Math.random() * 512;
    const w = 10 + Math.random() * 40;
    ctx.strokeStyle = `rgba(190, 235, 255, ${0.05 + Math.random() * 0.14})`;
    ctx.lineWidth = 0.8 + Math.random() * 1.6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + w * 0.3, y + 8, x + w * 0.6, y - 8, x + w, y + 2);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 6);
  return tex;
}

function buildRiver(scene) {
  const seg = 240;
  const width = 3.2;
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= seg; i += 1) {
    const t = i / seg;
    const p = riverCurve.getPoint(t);
    const tan = riverCurve.getTangent(t);
    const nx = -tan.z;
    const nz = tan.x;
    const len = Math.hypot(nx, nz) || 1;
    const w = width * (0.8 + 0.35 * Math.sin(t * 8.0));
    const wy = Math.min(1.4, Math.max(-3, terrainHeight(p.x, p.z) + carveRiver(p.x, p.z) + 0.32));
    positions.push(p.x + (nx / len) * w, wy, p.z + (nz / len) * w);
    positions.push(p.x - (nx / len) * w, wy, p.z - (nz / len) * w);
    uvs.push(0, t * 4, 1, t * 4);
    if (i < seg) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const tex = waterTexture();
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    color: 0x9fd8ef,
    metalness: 0.55,
    roughness: 0.18,
    transparent: true,
    opacity: 0.94,
    emissive: 0x143c50,
    emissiveIntensity: 0.9,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'river';
  mesh.receiveShadow = false;
  scene.add(mesh);
  return { mesh, tex };
}

/* ---------------- 装饰物 ---------------- */

function addMountains(scene) {
  const group = new THREE.Group();
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x5c574c, flatShading: true, roughness: 1 });
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xe8eef3, flatShading: true, roughness: 0.8 });
  let placed = 0;
  let guard = 0;
  while (placed < 22 && guard < 400) {
    guard += 1;
    const ang = rnd() * Math.PI * 2;
    const rad = 19 + rnd() * 13;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    if (distToRiver(x, z) < 6) continue;
    const h = 5 + rnd() * 10;
    const r = 3 + rnd() * 4;
    const geo = new THREE.ConeGeometry(r, h, 7, 1);
    const m = new THREE.Mesh(geo, rockMat);
    m.position.set(x, terrainHeight(x, z) + h / 2 - 1.2, z);
    m.rotation.y = rnd() * Math.PI;
    m.castShadow = false;
    m.receiveShadow = true;
    group.add(m);
    if (h > 9) {
      const snow = new THREE.Mesh(new THREE.ConeGeometry(r * 0.42, h * 0.34, 7, 1), snowMat);
      snow.position.set(x, terrainHeight(x, z) + h * 0.83 - 1.2, z);
      snow.rotation.y = m.rotation.y;
      group.add(snow);
    }
    placed += 1;
  }
  scene.add(group);
}

function addForest(scene) {
  const trunkGeo = new THREE.CylinderGeometry(0.05, 0.08, 0.55, 5);
  const leafGeo = new THREE.ConeGeometry(0.42, 1.35, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x483727, roughness: 1 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x304a28, roughness: 0.95, flatShading: true });
  const COUNT = 220;
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, COUNT);
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, COUNT);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  let i = 0;
  let guard = 0;
  while (i < COUNT && guard < 3000) {
    guard += 1;
    const ang = rnd() * Math.PI * 2;
    const rad = 9.5 + rnd() * 16;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    if (Math.abs(x) < 8.6 && Math.abs(z) < 8.6) continue;
    if (distToRiver(x, z) < 3.2) continue;
    let nearBase = false;
    for (const k in BASE_ANCHOR) {
      const [bx, bz] = BASE_ANCHOR[k];
      if (Math.hypot(x - bx, z - bz) < 3.6) nearBase = true;
    }
    if (nearBase) continue;
    const y = terrainHeight(x, z) - 0.1;
    if (y > 7) continue;
    const sc = 0.75 + rnd() * 0.85;
    p.set(x, y + 0.27 * sc, z);
    s.set(sc, sc, sc);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI);
    m.compose(p, q, s);
    trunks.setMatrixAt(i, m);
    p.set(x, y + 1.0 * sc, z);
    m.compose(p, q, s);
    leaves.setMatrixAt(i, m);
    i += 1;
  }
  trunks.count = i;
  leaves.count = i;
  trunks.castShadow = false;
  leaves.castShadow = false;
  leaves.receiveShadow = true;
  scene.add(trunks, leaves);
}

function makeTank(color = 0x4c5445) {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.35, flatShading: true });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x232821, roughness: 0.9 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.38, 1.8), bodyMat);
  body.position.y = 0.26;
  body.castShadow = true;
  g.add(body);
  const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.28, 7), bodyMat);
  turret.position.y = 0.58;
  turret.castShadow = true;
  g.add(turret);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 1.0, 6), darkMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.62, -0.95);
  g.add(barrel);
  for (let i = 0; i < 2; i += 1) {
    const track = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.26, 1.7), darkMat);
    track.position.set(0, 0.13, 0);
    track.scale.x = 1.0;
    track.scale.z = 1.0;
    track.position.x = i === 0 ? -0.02 : 0.02;
    g.add(track);
  }
  return g;
}

function makeTower() {
  const g = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x53422e, roughness: 1 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x6a6f72, roughness: 0.6, metalness: 0.5 });
  for (let i = 0; i < 4; i += 1) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.2, 5), woodMat);
    const sx = i % 2 ? 0.38 : -0.38;
    const sz = i < 2 ? 0.38 : -0.38;
    leg.position.set(sx, 1.1, sz);
    leg.rotation.z = -sx * 0.09;
    leg.rotation.x = sz * 0.09;
    leg.castShadow = true;
    g.add(leg);
  }
  const deck = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.1, 1.05), woodMat);
  deck.position.y = 2.15;
  deck.castShadow = true;
  g.add(deck);
  const rail = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.28, 0.06), woodMat);
  rail.position.set(0, 2.34, -0.5);
  g.add(rail);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshStandardMaterial({
    color: 0xffdf9a, emissive: 0xffb347, emissiveIntensity: 2.2,
  }));
  lamp.position.set(0.42, 2.4, 0.42);
  g.add(lamp);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.9, 4), metalMat);
  mast.position.y = 2.6;
  g.add(mast);
  return g;
}

function makeTent(color) {
  const g = new THREE.Group();
  const geo = new THREE.ConeGeometry(0.85, 0.95, 4, 1);
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.95, flatShading: true });
  const t = new THREE.Mesh(geo, mat);
  t.rotation.y = Math.PI / 4;
  t.position.y = 0.47;
  t.castShadow = true;
  g.add(t);
  return g;
}

function addProps(scene) {
  const group = new THREE.Group();

  // 四座瞭望塔
  const towerAng = [-2.35, -0.78, 0.78, 2.35];
  const towers = [];
  towerAng.forEach((a) => {
    const x = Math.cos(a) * 12.6;
    const z = Math.sin(a) * 12.6;
    const t = makeTower();
    t.position.set(x, terrainHeight(x, z), z);
    t.rotation.y = -a;
    group.add(t);
    towers.push(t);
  });

  // 装甲车
  const tankSpots = [[-13.4, 3.2], [13.2, -4.6], [4.4, 14.2], [-5.2, -14.6]];
  tankSpots.forEach(([x, z], i) => {
    const tank = makeTank(i % 2 ? 0x4b4f3f : 0x50503f);
    tank.position.set(x, terrainHeight(x, z), z);
    tank.rotation.y = rnd() * Math.PI * 2;
    group.add(tank);
  });

  // 帐篷靠近各机场
  const tentColors = [0x6b5b3e, 0x5c6047, 0x5a4a3a, 0x4f5a4a];
  Object.keys(BASE_ANCHOR).forEach((color, i) => {
    const [bx, bz] = BASE_ANCHOR[color];
    const ang = Math.atan2(bz, bx);
    for (let k = 0; k < 2; k += 1) {
      const a = ang + (k === 0 ? 0.55 : -0.55);
      const x = bx + Math.cos(a) * 3.7;
      const z = bz + Math.sin(a) * 3.7;
      const tent = makeTent(tentColors[i]);
      tent.position.set(x, terrainHeight(x, z), z);
      tent.rotation.y = rnd() * Math.PI;
      group.add(tent);
    }
  });

  // 油桶
  const barrelGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.55, 7);
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0x7a5a2c, roughness: 0.8, metalness: 0.3 });
  for (let i = 0; i < 16; i += 1) {
    const ang = rnd() * Math.PI * 2;
    const rad = 10 + rnd() * 6;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    if (Math.abs(x) < 8.4 && Math.abs(z) < 8.4) continue;
    const b = new THREE.Mesh(barrelGeo, barrelMat);
    b.position.set(x, terrainHeight(x, z) + 0.27, z);
    b.castShadow = true;
    group.add(b);
  }

  group.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
  scene.add(group);
  return { group, towers };
}

function smokeTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(210,215,220,0.9)');
  g.addColorStop(0.45, 'rgba(150,158,166,0.45)');
  g.addColorStop(1, 'rgba(120,130,140,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function addSmoke(scene) {
  const tex = smokeTexture();
  const plumes = [];
  const spots = [[-15.5, -8.5], [12.8, 9.5], [-3.5, 16.5], [16.5, -13.5]];
  spots.forEach(([x, z], si) => {
    const baseY = terrainHeight(x, z);
    for (let i = 0; i < 8; i += 1) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.1, depthWrite: false, color: 0x9aa3ab });
      const sp = new THREE.Sprite(mat);
      const s = 1.2 + i * 0.55;
      sp.scale.set(s, s, 1);
      sp.userData = { i, baseY, x, z, phase: si * 1.7 + i * 0.32 };
      scene.add(sp);
      plumes.push(sp);
    }
  });
  return plumes;
}

/* ---------------- 主入口 ---------------- */

export function buildEnvironment(scene) {
  scene.fog = new THREE.Fog(0x2c3b47, 55, 180);

  buildSky(scene);

  const hemi = new THREE.HemisphereLight(0xb2cdfa, 0x4a3f2c, 1.1);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffd9ac, 2.5);
  sun.position.set(16, 26, -14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -18;
  sun.shadow.camera.right = 18;
  sun.shadow.camera.top = 18;
  sun.shadow.camera.bottom = -18;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 80;
  sun.shadow.bias = -0.0012;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(sun.target);

  const fill = new THREE.DirectionalLight(0x5a86c8, 0.55);
  fill.position.set(-18, 12, 16);
  scene.add(fill);

  buildTerrain(scene);
  const river = buildRiver(scene);
  addMountains(scene);
  addForest(scene);
  const props = addProps(scene);
  const plumes = addSmoke(scene);

  const update = (dt, t) => {
    river.tex.offset.y = (t * 0.045) % 1;
    plumes.forEach((sp) => {
      const u = sp.userData;
      const cycle = 9;
      const p = ((t * 0.08 + u.phase) % cycle) / cycle;
      const y = u.baseY + 1.2 + p * 12;
      sp.position.set(u.x + Math.sin(p * 5 + u.phase) * 1.6, y, u.z + Math.cos(p * 4 + u.phase) * 1.2);
      const s = 1.4 + p * 7;
      sp.scale.set(s, s, 1);
      sp.material.opacity = Math.sin(p * Math.PI) * 0.22;
    });
  };

  return { update, sun, towers: props.towers, river: river.mesh };
}

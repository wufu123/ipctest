import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildEnvironment } from './environment.js';
import { buildBoard } from './board.js';
import { createPlane } from './plane.js';
import {
  planePoint, HOVER_Y, CELL_TOP, baseYaw, basePoint,
} from './geometry.js';

const BASE_Y = 0.62;

function key(color, idx) { return `${color}:${idx}`; }

export class World {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
    this.camera.position.set(0, 16, 19);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 2.2;
    this.controls.maxDistance = 46;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minPolarAngle = 0.12;
    this.controls.target.set(0, 0.6, 0);
    this.controls.enablePan = false;

    this.env = buildEnvironment(this.scene);
    this.board = buildBoard(this.scene);

    this.planes = new Map();
    this.pickables = [];
    this.tweens = [];
    this.viewMode = 'follow';
    this.focus = null;
    this.camAnim = null;
    this.time = 0;
    this.lastTime = performance.now();
    this.onPick = null;

    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();

    this.bindPointer();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.renderer.setAnimationLoop(() => this.frame());
    this.frameOverview(true);
  }

  /* ---------- 场景装配 ---------- */

  setSeats(seats) {
    this.planes.forEach((p) => {
      this.scene.remove(p.group);
      this.scene.remove(p.ring);
    });
    this.planes.clear();
    this.pickables = [];
    seats.forEach((seat) => {
      for (let i = 0; i < 4; i += 1) {
        const built = createPlane(seat.hex);
        const group = built.group;
        group.userData.plane = { color: seat.color, idx: i };
        this.scene.add(group);
        group.traverse((o) => { if (o.isMesh) o.castShadow = true; });

        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.4, 0.52, 28),
          new THREE.MeshBasicMaterial({
            color: seat.hex, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false,
          }),
        );
        ring.rotation.x = -Math.PI / 2;
        this.scene.add(ring);

        const p = basePoint(seat.color, i);
        const yaw = baseYaw(seat.color);
        group.position.set(p.x, BASE_Y, p.z);
        group.rotation.y = yaw + 0.3;
        ring.position.set(p.x, 0.2, p.z);

        const plane = {
          color: seat.color,
          idx: i,
          group,
          ring,
          prop: built.prop,
          flame: built.flame,
          model: built.model,
          phase: Math.random() * 6.28,
          bobSeed: Math.random(),
          pos: -1,
          groundY: 0.2,
          selected: false,
          movable: false,
          yaw: yaw + 0.3,
        };
        this.planes.set(key(seat.color, i), plane);
        this.pickables.push(group);
      }
    });
  }

  resetPositions() {
    this.planes.forEach((p) => {
      const pt = basePoint(p.color, p.idx);
      p.group.position.set(pt.x, BASE_Y, pt.z);
      p.ring.position.set(pt.x, 0.2, pt.z);
      p.pos = -1;
      p.groundY = 0.2;
      p.yaw = baseYaw(p.color) + 0.3;
      p.group.rotation.y = p.yaw;
    });
  }

  getPlane(color, idx) { return this.planes.get(key(color, idx)); }

  pointFor(color, idx, pos) {
    const pt = planePoint(color, idx, pos);
    const y = pos < 0 ? BASE_Y : HOVER_Y;
    return new THREE.Vector3(pt.x, y, pt.z);
  }

  placeInstant(color, idx, pos) {
    const p = this.getPlane(color, idx);
    if (!p) return;
    const v = this.pointFor(color, idx, pos);
    p.group.position.copy(v);
    p.pos = pos;
    p.groundY = pos < 0 ? 0.2 : CELL_TOP + 0.04;
    p.ring.position.set(v.x, p.groundY, v.z);
    if (pos < 0) {
      p.yaw = baseYaw(color) + 0.3;
    } else if (pos >= 48 && pos <= 52) {
      p.yaw = baseYaw(color) + Math.PI;
    } else if (pos >= 53) {
      const a = Math.atan2(v.x, v.z);
      p.yaw = a + Math.PI;
    }
    p.group.rotation.y = p.yaw;
  }

  /* ---------- 补间 ---------- */

  tween(duration, fn) {
    return new Promise((resolve) => {
      const start = performance.now();
      this.tweens.push({ start, duration, fn, resolve });
    });
  }

  stepTweens(now) {
    if (!this.tweens.length) return;
    const rest = [];
    this.tweens.forEach((tw) => {
      const k = Math.min(1, (now - tw.start) / tw.duration);
      tw.fn(k);
      if (k >= 1) tw.resolve();
      else rest.push(tw);
    });
    this.tweens = rest;
  }

  async moveAlong(plane, points, opts = {}) {    const perCell = opts.perCell || 0.17;
    const arc = opts.arc || 0;
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      const dist = Math.max(0.8, Math.hypot(b.x - a.x, b.z - a.z));
      const dur = perCell * dist;
      const dir = Math.atan2(b.x - a.x, b.z - a.z);
      // 平滑转向
      let targetYaw = dir;
      let delta = targetYaw - plane.yaw;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const startYaw = plane.yaw;
      plane.yaw = targetYaw;
      // eslint-disable-next-line no-await-in-loop
      await this.tween(dur, (k) => {
        const e = k * k * (3 - 2 * k);
        plane.group.position.x = a.x + (b.x - a.x) * e;
        plane.group.position.z = a.z + (b.z - a.z) * e;
        const lift = Math.sin(k * Math.PI) * arc;
        plane.group.position.y = a.y + (b.y - a.y) * e + lift;
        plane.group.rotation.y = startYaw + delta * e;
        plane.group.rotation.z = Math.sin(k * Math.PI) * 0.35 * (arc > 1 ? 1 : 0.25);
      });
      plane.group.rotation.z = 0;
    }
  }

  /* ---------- 选中 / 高亮 ---------- */

  setPlayable(color, indices) {
    this.planes.forEach((p) => {
      p.movable = p.color === color && indices.includes(p.idx);
    });
  }

  setSelected(color, idx) {
    this.planes.forEach((p) => {
      p.selected = p.color === color && p.idx === idx;
    });
  }

  showHighlights(points) {
    this.board.setHighlights(points);
  }

  clearHighlights() {
    this.board.setHighlights([]);
  }

  /** 命中 / 起飞 / 归航的冲击波特效 */
  burst(pos, color = 0xffd08a) {
    for (let n = 0; n < 2; n += 1) {
      const geo = new THREE.RingGeometry(0.12, 0.2, 26);
      const mat = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false,
      });
      const m = new THREE.Mesh(geo, mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(pos.x, 0.72, pos.z);
      this.scene.add(m);
      setTimeout(() => {
        this.tween(560, (k) => {
          const s = 1 + k * 5.5;
          m.scale.set(s, s, s);
          m.material.opacity = (1 - k) * 0.85;
        }).then(() => {
          this.scene.remove(m);
          geo.dispose();
          mat.dispose();
        });
      }, n * 120);
    }
  }

  /* ---------- 相机 ---------- */

  setViewMode(mode, color, idx, reframe = true) {
    this.viewMode = mode;
    if (color && idx !== undefined && idx !== null) {
      this.focus = { color, idx };
    }
    if (mode === 'map') {
      this.frameOverview();
      return;
    }
    const plane = this.focus ? this.getPlane(this.focus.color, this.focus.idx) : null;
    const target = plane
      ? plane.group.position.clone().setY(plane.group.position.y + 0.3)
      : new THREE.Vector3(0, 0.6, 0);
    if (reframe) {
      const dist = mode === 'piece' ? 7 : 8.6;
      const dir = new THREE.Vector3(0, mode === 'piece' ? 1.0 : 1.12, 1).normalize();
      this.animateCamera(target, target.clone().add(dir.multiplyScalar(dist)), 620);
    }
  }

  animateCamera(target, camPos, dur = 700) {
    this.camAnim = {
      start: performance.now(),
      dur,
      fromT: this.controls.target.clone(),
      fromC: this.camera.position.clone(),
      target,
      camPos,
    };
  }

  frameOverview(instant) {
    const target = new THREE.Vector3(0, 0.2, 0);
    const vFov = (this.camera.fov * Math.PI) / 180;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const half = 10.3;
    const dist = Math.max(half / Math.tan(vFov / 2), half / Math.tan(hFov / 2)) * 0.98;
    const dir = new THREE.Vector3(0, 1.32, 1).normalize();
    const camPos = target.clone().add(dir.multiplyScalar(Math.min(62, Math.max(22, dist))));
    if (instant) {
      this.camAnim = null;
      this.controls.target.copy(target);
      this.camera.position.copy(camPos);
      this.controls.update();
      return;
    }
    this.animateCamera(target, camPos, 760);
  }

  /* ---------- 指针 ---------- */

  bindPointer() {
    let downX = 0;
    let downY = 0;
    let downT = 0;
    this.canvas.addEventListener('pointerdown', (e) => {
      downX = e.clientX;
      downY = e.clientY;
      downT = performance.now();
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (moved > 10 || performance.now() - downT > 600) return;
      const rect = this.canvas.getBoundingClientRect();
      this.pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(this.pickables, true);
      if (!hits.length) return;
      let obj = hits[0].object;
      while (obj && !obj.userData.plane) obj = obj.parent;
      if (obj && obj.userData.plane && this.onPick) {
        this.onPick(obj.userData.plane.color, obj.userData.plane.idx);
      }
    });
  }

  /* ---------- 帧循环 ---------- */

  frame() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.time += dt;
    const t = this.time;

    this.stepTweens(now);
    this.env.update(dt, t);
    this.board.update(dt, t);
    this.board.pulseHighlights(t);

    this.planes.forEach((p) => {
      const bob = Math.sin(t * 2.1 + p.phase) * 0.045;
      p.model.position.y = bob;
      p.model.rotation.z = Math.sin(t * 1.5 + p.phase) * 0.05;
      p.model.rotation.y = Math.sin(t * 0.75 + p.phase * 0.6) * 0.2;
      p.model.rotation.x = Math.sin(t * 1.1 + p.phase * 1.3) * 0.03;
      p.prop.rotation.z += dt * (p.movable ? 26 : 14);
      if (p.flame) {
        const s = 0.65 + Math.sin(t * 18 + p.phase) * 0.18;
        p.flame.scale.set(1, s, 1);
        p.flame.material.opacity = p.movable ? 0.55 : 0.28;
      }
      const wantRing = p.movable ? 0.55 + Math.sin(t * 4) * 0.22 : (p.selected ? 0.34 : 0);
      p.ring.material.opacity += (wantRing - p.ring.material.opacity) * Math.min(1, dt * 8);
      p.ring.rotation.z += dt * (p.movable ? 1.2 : 0.4);
      p.ring.position.x = p.group.position.x;
      p.ring.position.z = p.group.position.z;
      p.ring.visible = p.ring.material.opacity > 0.02;
    });

    // 相机
    if (this.camAnim) {
      const k = Math.min(1, (now - this.camAnim.start) / this.camAnim.dur);
      const e = k * k * (3 - 2 * k);
      this.controls.target.lerpVectors(this.camAnim.fromT, this.camAnim.target, e);
      this.camera.position.lerpVectors(this.camAnim.fromC, this.camAnim.camPos, e);
      if (k >= 1) this.camAnim = null;
    } else if (this.viewMode !== 'map' && this.focus) {
      const plane = this.getPlane(this.focus.color, this.focus.idx);
      if (plane) {
        this._tmp.copy(plane.group.position);
        this._tmp.y += 0.3;
        this._tmp2.copy(this._tmp).sub(this.controls.target).multiplyScalar(Math.min(1, dt * 9));
        this.controls.target.add(this._tmp2);
        this.camera.position.add(this._tmp2);
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const el = this.canvas;
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.viewMode === 'map' && !this.camAnim) this.frameOverview(true);
  }
}

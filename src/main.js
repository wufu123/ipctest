import './styles.css';
import { World } from './scene/world.js';
import { Hud } from './ui/hud.js';
import { Game } from './game/controller.js';
import { NetSession } from './game/sessions.js';

const canvas = document.getElementById('scene');
const world = new World(canvas);
const hud = new Hud({});
const game = new Game(world, hud);

let net = null;

hud.onCreate = async (name) => {
  const s = new NetSession();
  try {
    await s.connect();
  } catch (e) {
    hud.toast(e.message || '联机服务不可用');
    return;
  }
  net = s;
  game.attachNet(s, null);
  s.create(name);
};

hud.onJoin = async (code, name) => {
  if (!/^\d{4}$/.test(code)) {
    hud.toast('请输入 4 位房间号');
    return;
  }
  const s = new NetSession();
  try {
    await s.connect();
  } catch (e) {
    hud.toast(e.message || '联机服务不可用');
    return;
  }
  net = s;
  game.attachNet(s, null);
  s.join(code, name);
};

hud.onLocal = () => {
  game.startLocal(hud.name());
};

hud.onStart = () => {
  if (game.session && game.session.start) game.session.start();
};

hud.onLeave = () => {
  if (net) { net.leave(); net = null; }
  game.exit();
};

hud.onCopy = async () => {
  const code = net && net.roomCode;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    hud.toast(`邀请码 ${code} 已复制`);
  } catch {
    hud.toast(`邀请码 ${code}`);
  }
};

world.setViewMode('map');

// 预热一次渲染，避免首帧黑屏
setTimeout(() => world.resize(), 60);

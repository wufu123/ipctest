/**
 * server.js — 远程桌面教学工具的中继服务器
 *
 * 职责（对应远程桌面开发中的「信令 + 媒体转发」层）：
 *   1. 管理房间：一个 host（主控/被共享方）+ 若干 viewer（查看/控制方）
 *   2. 转发媒体流：host 把编码后的画面分片（webm）发给服务器，服务器广播给同房间 viewer
 *   3. 转发输入事件：viewer 把鼠标/键盘事件发给服务器，服务器转发给 host
 *   4. 简单的控制授权：viewer 申请控制 → host 同意后才能发送输入
 *
 * 说明：这里用 WebSocket 做媒体中继（而非 WebRTC P2P），目的是让学习路径更直观——
 *      每一帧画面、每一个输入事件都经过这里，便于理解数据是怎么流动的。
 *      真实产品（TeamViewer / 向日葵 / RDP）通常用 P2P + 自定义协议降低延迟，
 *      但「采集→编码→传输→解码→渲染→输入回传」这条主干是完全一样的。
 */

const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// 房间表：roomId -> { host, viewers:Set, meta, controller: viewerId }
const rooms = new Map();

function sendJSON(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, { host: null, viewers: new Set(), meta: null, controller: null });
  }
  return rooms.get(roomId);
}

function broadcastToViewers(room, obj, exclude) {
  room.viewers.forEach((v) => {
    if (v !== exclude && v.readyState === 1) v.send(JSON.stringify(obj));
  });
}

wss.on('connection', (ws) => {
  ws.roomId = null;
  ws.role = null;       // 'host' | 'viewer'
  ws.viewerId = null;   // 仅 viewer 有
  ws.name = null;

  ws.on('message', (data, isBinary) => {
    // —— 二进制消息 = 媒体分片（host → 所有 viewer）——
    if (isBinary) {
      const room = rooms.get(ws.roomId);
      if (room && ws.role === 'host') {
        room.viewers.forEach((v) => {
          if (v.readyState === 1) v.send(data, { binary: true });
        });
      }
      return;
    }

    // —— 文本消息 = 信令 / 控制指令（JSON）——
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    handleMessage(ws, msg);
  });

  ws.on('close', () => cleanup(ws));
  ws.on('error', () => cleanup(ws));
});

function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'join': {
      const room = getRoom(msg.roomId);
      if (msg.role === 'host') {
        // 一个房间只允许一个 host；重复入会踢掉旧的
        if (room.host && room.host !== ws) {
          sendJSON(room.host, { type: 'kicked', reason: '新的主控端加入，你已被替换' });
          room.host.terminate();
        }
        room.host = ws;
        ws.role = 'host';
        ws.roomId = msg.roomId;
        ws.name = msg.name || '老师';
        sendJSON(ws, { type: 'joined', role: 'host', roomId: msg.roomId });
        // 通知已在房间的 viewer：host 上线了
        broadcastToViewers(room, { type: 'host-online', hostName: ws.name });
        // 如果有缓存的流元信息，立刻发给新 host 是不需要的；发给后续 viewer 用
      } else {
        ws.role = 'viewer';
        ws.roomId = msg.roomId;
        ws.viewerId = Math.random().toString(36).slice(2, 8);
        ws.name = msg.name || '学生' + ws.viewerId;
        room.viewers.add(ws);
        sendJSON(ws, { type: 'joined', role: 'viewer', roomId: msg.roomId, viewerId: ws.viewerId });
        // 把当前流的元信息告诉新来的 viewer，让它能初始化解码器
        if (room.meta) sendJSON(ws, { type: 'meta', ...room.meta });
        if (room.host) sendJSON(ws, { type: 'host-online', hostName: room.host.name });
        // 通知 host 有新 viewer
        sendJSON(room.host, {
          type: 'viewer-joined',
          viewerId: ws.viewerId,
          name: ws.name,
          count: room.viewers.size,
        });
      }
      break;
    }

    case 'meta': {
      // host 上报流的元信息（MIME、分辨率），缓存并广播给所有 viewer
      if (ws.role !== 'host') return;
      const room = rooms.get(ws.roomId);
      if (!room) return;
      room.meta = { mime: msg.mime, width: msg.width, height: msg.height };
      broadcastToViewers(room, { type: 'meta', ...room.meta });
      break;
    }

    case 'request-control': {
      // viewer 申请控制权 → 转发给 host，由 host 决定是否同意
      if (ws.role !== 'viewer') return;
      const room = rooms.get(ws.roomId);
      sendJSON(room && room.host, { type: 'request-control', viewerId: ws.viewerId, name: ws.name });
      break;
    }

    case 'grant-control': {
      // host 同意/拒绝某个 viewer 的控制请求
      if (ws.role !== 'host') return;
      const room = rooms.get(ws.roomId);
      const target = [...room.viewers].find((v) => v.viewerId === msg.viewerId);
      if (!target) return;
      if (msg.allowed) room.controller = target;
      else if (room.controller === target) room.controller = null;
      sendJSON(target, { type: 'control-result', allowed: !!msg.allowed });
      // 通知所有 viewer 当前控制者是谁
      broadcastToViewers(room, {
        type: 'controller-changed',
        viewerId: room.controller ? room.controller.viewerId : null,
        name: room.controller ? room.controller.name : null,
      });
      break;
    }

    case 'release-control': {
      if (ws.role !== 'viewer') return;
      const room = rooms.get(ws.roomId);
      if (room && room.controller === ws) {
        room.controller = null;
        broadcastToViewers(room, { type: 'controller-changed', viewerId: null, name: null });
        sendJSON(room.host, { type: 'viewer-released', viewerId: ws.viewerId });
      }
      break;
    }

    case 'input': {
      // 输入事件转发：只有当前控制者的输入才会被送给 host
      if (ws.role !== 'viewer') return;
      const room = rooms.get(ws.roomId);
      if (!room || room.controller !== ws) return;
      sendJSON(room.host, { type: 'input', event: msg.event, from: ws.viewerId });
      break;
    }

    case 'chat': {
      // 课堂文字聊天：广播给房间内所有人
      const room = rooms.get(ws.roomId);
      if (!room) return;
      const payload = { type: 'chat', from: ws.name || '匿名', text: String(msg.text || '').slice(0, 500) };
      sendJSON(room.host, payload);
      broadcastToViewers(room, payload);
      break;
    }

    case 'leave': {
      cleanup(ws);
      break;
    }
  }
}

function cleanup(ws) {
  const room = rooms.get(ws.roomId);
  if (!room) return;
  if (ws.role === 'host') {
    room.host = null;
    room.meta = null;
    room.controller = null;
    broadcastToViewers(room, { type: 'host-offline' });
    broadcastToViewers(room, { type: 'controller-changed', viewerId: null, name: null });
  } else if (ws.role === 'viewer') {
    room.viewers.delete(ws);
    if (room.controller === ws) {
      room.controller = null;
      broadcastToViewers(room, { type: 'controller-changed', viewerId: null, name: null });
    }
    sendJSON(room.host, { type: 'viewer-left', viewerId: ws.viewerId, count: room.viewers.size });
  }
  // 房间空了就回收
  if (!room.host && room.viewers.size === 0) rooms.delete(ws.roomId);
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`远程桌面教学工具已启动: http://localhost:${PORT}`);
  console.log(`主控端(老师)打开 /host.html ，查看端(学生)打开 /viewer.html`);
});

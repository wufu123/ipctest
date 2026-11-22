// Minimal RFB 3.8 client over WebSocket: handshake, Raw decoding, input events.
// This file intentionally stays small and explicit so the protocol is readable.

const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d', { alpha: false });
const urlInput = document.getElementById('url');
const connectButton = document.getElementById('connect');
const statusEl = document.getElementById('status');
const statsEl = document.getElementById('stats');

class ByteStream {
  constructor() {
    this.chunks = [];
    this.length = 0;
    this.waiters = [];
  }

  push(chunk) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    this.chunks.push(bytes);
    this.length += bytes.length;
    this.pump();
  }

  pump() {
    while (this.waiters.length) {
      const waiter = this.waiters[0];
      if (this.length < waiter.size) break;
      this.waiters.shift();
      waiter.resolve(this.take(waiter.size));
    }
  }

  read(size) {
    if (this.length >= size) return Promise.resolve(this.take(size));
    return new Promise((resolve, reject) => this.waiters.push({ size, resolve, reject }));
  }

  fail(error) {
    while (this.waiters.length) this.waiters.shift().reject(error);
  }

  take(size) {
    const out = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const head = this.chunks[0];
      const need = size - offset;
      if (head.length <= need) {
        out.set(head, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        out.set(head.subarray(0, need), offset);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.length -= size;
    return out;
  }
}

const readU16 = (buf, offset) => (buf[offset] << 8) | buf[offset + 1];
const readU32 = (buf, offset) =>
  ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
const writeU16 = (buf, offset, value) => {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
};
const writeU32 = (buf, offset, value) => {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
};

let socket = null;
let stream = null;
let running = false;
let framebufferWidth = 0;
let framebufferHeight = 0;
let buttonMask = 0;
let frameCounter = 0;
let byteCounter = 0;
let statFrames = 0;
let statBytes = 0;
let lastStatsAt = performance.now();

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function requestFrame(incremental) {
  const message = new Uint8Array(10);
  message[0] = 3; // FramebufferUpdateRequest
  message[1] = incremental ? 1 : 0;
  writeU16(message, 2, 0);
  writeU16(message, 4, 0);
  writeU16(message, 6, framebufferWidth);
  writeU16(message, 8, framebufferHeight);
  socket.send(message);
}

function drawRaw(x, y, width, height, data) {
  const source = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const image = ctx.createImageData(width, height);
  const target = new Uint32Array(image.data.buffer);

  // Server sends 0x00RRGGBB packed little-endian; ImageData wants 0xAABBGGRR.
  for (let i = 0; i < source.length; i++) {
    const value = source[i];
    target[i] = 0xff000000
      | ((value & 0xff) << 16)
      | (value & 0xff00)
      | ((value >>> 16) & 0xff);
  }

  ctx.putImageData(image, x, y);
  byteCounter += data.length;
  statBytes += data.length;
}

function sendKey(down, keysym) {
  if (!running || !keysym) return;
  const message = new Uint8Array(8);
  message[0] = 4; // KeyEvent
  message[1] = down ? 1 : 0;
  writeU32(message, 4, keysym);
  socket.send(message);
}

function sendPointer(x, y, mask = buttonMask) {
  if (!running) return;
  const message = new Uint8Array(6);
  message[0] = 5; // PointerEvent
  message[1] = mask & 0xff;
  writeU16(message, 2, x);
  writeU16(message, 4, y);
  socket.send(message);
}

const KEYSYMS = {
  Enter: 0xff0d,
  Backspace: 0xff08,
  Tab: 0xff09,
  Escape: 0xff1b,
  ' ': 0x20,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  Delete: 0xffff,
  Home: 0xff50,
  End: 0xff57,
  PageUp: 0xff55,
  PageDown: 0xff56,
  Insert: 0xff63,
  Shift: 0xffe1,
  Control: 0xffe3,
  Alt: 0xffe9,
  AltGraph: 0xff7e,
  Meta: 0xffeb,
  CapsLock: 0xffe5,
  NumLock: 0xff7f,
  ScrollLock: 0xff14,
  Pause: 0xff13,
  PrintScreen: 0xff61,
};
for (let i = 1; i <= 12; i++) KEYSYMS[`F${i}`] = 0xffbd + i;

function keysymFor(event) {
  if (KEYSYMS[event.key] !== undefined) return KEYSYMS[event.key];
  if (event.key.length === 1) {
    const code = event.key.codePointAt(0);
    if (code >= 0x41 && code <= 0x5a) return code + 0x20; // Shift is sent separately.
    if (code >= 0x20 && code <= 0xff) return code;
  }
  return 0;
}

function framebufferPoint(event) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.round(((event.clientX - rect.left) * framebufferWidth) / rect.width);
  const y = Math.round(((event.clientY - rect.top) * framebufferHeight) / rect.height);
  return {
    x: Math.max(0, Math.min(framebufferWidth - 1, x)),
    y: Math.max(0, Math.min(framebufferHeight - 1, y)),
  };
}

const MOUSE_BITS = { 0: 1, 1: 2, 2: 4 };

canvas.addEventListener('mousedown', (event) => {
  canvas.focus();
  buttonMask |= MOUSE_BITS[event.button] || 0;
  const { x, y } = framebufferPoint(event);
  sendPointer(x, y);
  event.preventDefault();
});

window.addEventListener('mouseup', (event) => {
  buttonMask &= ~(MOUSE_BITS[event.button] || 0);
  const { x, y } = framebufferPoint(event);
  sendPointer(x, y);
});

let pendingMove = 0;
let manualClose = false;
canvas.addEventListener('mousemove', (event) => {
  const { x, y } = framebufferPoint(event);
  if (pendingMove) cancelAnimationFrame(pendingMove);
  pendingMove = requestAnimationFrame(() => {
    pendingMove = 0;
    sendPointer(x, y);
  });
});

canvas.addEventListener('contextmenu', (event) => event.preventDefault());

canvas.addEventListener('wheel', (event) => {
  const { x, y } = framebufferPoint(event);
  const wheelBit = event.deltaY < 0 ? 8 : 16; // RFB wheel up / down
  sendPointer(x, y, buttonMask | wheelBit);
  setTimeout(() => sendPointer(x, y), 40);
  event.preventDefault();
}, { passive: false });

canvas.addEventListener('keydown', (event) => {
  const keysym = keysymFor(event);
  if (!keysym) return;
  sendKey(true, keysym);
  if (['Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(event.key))
    event.preventDefault();
});

canvas.addEventListener('keyup', (event) => {
  const keysym = keysymFor(event);
  if (keysym) sendKey(false, keysym);
});

async function connect(url) {
  manualClose = false;
  socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  stream = new ByteStream();

  socket.addEventListener('message', (event) => stream.push(new Uint8Array(event.data)));
  socket.addEventListener('close', () => {
    running = false;
    connectButton.textContent = '连接';
    if (stream) stream.fail(new Error('连接已关闭'));
    if (!manualClose) setStatus('连接已关闭');
  });

  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('WebSocket 连接失败')), { once: true });
  });

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const serverVersion = decoder.decode(await stream.read(12));
  if (!serverVersion.startsWith('RFB 003.'))
    throw new Error(`不是 RFB 服务端: ${JSON.stringify(serverVersion)}`);

  socket.send(encoder.encode('RFB 003.008\n'));

  const securityCount = (await stream.read(1))[0];
  if (securityCount === 0) {
    const reasonLength = readU32(await stream.read(4), 0);
    const reason = decoder.decode(await stream.read(reasonLength));
    throw new Error(`服务端拒绝连接: ${reason}`);
  }
  const securityTypes = await stream.read(securityCount);
  if (!securityTypes.includes(1))
    throw new Error(`服务端未提供 None 安全类型: ${Array.from(securityTypes)}`);

  socket.send(new Uint8Array([1])); // None
  const securityResult = readU32(await stream.read(4), 0);
  if (securityResult !== 0)
    throw new Error(`安全握手失败: ${securityResult}`);

  socket.send(new Uint8Array([1])); // ClientInit: shared

  const serverInit = await stream.read(24);
  framebufferWidth = readU16(serverInit, 0);
  framebufferHeight = readU16(serverInit, 2);
  const serverBpp = serverInit[4];
  const nameLength = readU32(serverInit, 20);
  const name = decoder.decode(await stream.read(nameLength));

  canvas.width = framebufferWidth;
  canvas.height = framebufferHeight;

  // Request a predictable 32bpp little-endian pixel format.
  const pixelFormat = new Uint8Array(20);
  pixelFormat[0] = 0; // SetPixelFormat
  pixelFormat[4] = 32;
  pixelFormat[5] = 24;
  pixelFormat[6] = 0;
  pixelFormat[7] = 1;
  writeU16(pixelFormat, 8, 255);
  writeU16(pixelFormat, 10, 255);
  writeU16(pixelFormat, 12, 255);
  pixelFormat[14] = 16;
  pixelFormat[15] = 8;
  pixelFormat[16] = 0;
  socket.send(pixelFormat);

  // Raw + Tight (JPEG filter). The negative pseudo-encoding asks the server
  // for JPEG quality level 5 (roughly 60-75 depending on the server).
  const encodings = [0, 7, -27];
  const setEncodings = new Uint8Array(4 + encodings.length * 4);
  setEncodings[0] = 2;
  writeU16(setEncodings, 2, encodings.length);
  encodings.forEach((encoding, index) => writeU32(setEncodings, 4 + index * 4, encoding));
  socket.send(setEncodings);

  running = true;
  connectButton.textContent = '断开';
  setStatus(`已连接 ${name} · ${framebufferWidth}×${framebufferHeight} · 服务端 ${serverBpp}bpp`);

  requestFrame(false);
  runLoop(decoder);
}

async function drawTightJpeg(x, y, width, height) {
  const control = (await stream.read(1))[0];
  const filterId = control >> 4; // 0x08 fill, 0x09 JPEG, otherwise zlib paths.

  if (filterId === 8) {
    const pixel = await stream.read(3);
    ctx.fillStyle = `rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`;
    ctx.fillRect(x, y, width, height);
    return;
  }
  if (filterId !== 9)
    throw new Error(`不支持的 Tight 过滤器: ${filterId}`);

  let length = 0;
  let shift = 0;
  let byte = 0;
  do {
    byte = (await stream.read(1))[0];
    length |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);

  const jpeg = await stream.read(length);
  const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
  ctx.drawImage(bitmap, x, y, width, height);
  if (bitmap.close) bitmap.close();
  byteCounter += jpeg.length;
  statBytes += jpeg.length;
}

async function runLoop(decoder) {
  try {
    while (running) {
      const messageType = (await stream.read(1))[0];

      if (messageType === 0) {
        const header = await stream.read(3);
        const rectangleCount = readU16(header, 1);
        for (let i = 0; i < rectangleCount; i++) {
          const rect = await stream.read(12);
          const x = readU16(rect, 0);
          const y = readU16(rect, 2);
          const width = readU16(rect, 4);
          const height = readU16(rect, 6);
          const encoding = readU32(rect, 8);
          if (encoding === 0) {
            const data = await stream.read(width * height * 4);
            drawRaw(x, y, width, height, data);
          } else if (encoding === 7) {
            await drawTightJpeg(x, y, width, height);
          } else {
            throw new Error(`不支持的编码: ${encoding}`);
          }
        }
        frameCounter++;
        statFrames++;
        requestFrame(true);
      } else if (messageType === 2) {
        // Bell: nothing to render.
      } else if (messageType === 3) {
        const header = await stream.read(7);
        const length = readU32(header, 3);
        const text = decoder.decode(await stream.read(length));
        console.log('[rda] server clipboard:', text);
      } else {
        throw new Error(`未知服务端消息类型: ${messageType}`);
      }
    }
  } catch (error) {
    running = false;
    if (!manualClose) setStatus(`失败: ${error.message}`, true);
    if (socket) socket.close();
  }
}

connectButton.addEventListener('click', async () => {
  if (running) {
    manualClose = true;
    socket.close();
    return;
  }

  connectButton.disabled = true;
  setStatus('连接中…');
  try {
    await connect(urlInput.value.trim());
  } catch (error) {
    running = false;
    connectButton.textContent = '连接';
    if (!manualClose) setStatus(`失败: ${error.message}`, true);
    if (socket) socket.close();
  } finally {
    connectButton.disabled = false;
  }
});

setInterval(() => {
  const now = performance.now();
  const seconds = (now - lastStatsAt) / 1000;
  if (seconds > 0) {
    const fps = statFrames / seconds;
    const kbps = statBytes / seconds / 1024;
    statsEl.textContent = `${fps.toFixed(1)} fps · ${kbps.toFixed(0)} KB/s · ${frameCounter} 帧`;
  }
  statFrames = 0;
  statBytes = 0;
  lastStatsAt = now;
}, 1000);

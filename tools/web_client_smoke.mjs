#!/usr/bin/env node
// Runs the real client-web/src/main.js against a real RFB server using a tiny DOM shim.
// Verifies: handshake, Raw frame decoding, pointer/key message encoding.

import assert from 'node:assert/strict';

const handlers = {};
const windowHandlers = {};
const frames = [];
const jpegFrames = [];

const canvas = {
  width: 0,
  height: 0,
  style: {},
  _handlers: {},
  getContext() {
    return {
      createImageData(width, height) {
        return { width, height, data: new Uint8ClampedArray(width * height * 4) };
      },
      putImageData(image, x, y) {
        frames.push({ image, x, y });
      },
      drawImage(bitmap, x, y, width, height) {
        jpegFrames.push({ bitmap, x, y, width, height });
      },
      fillRect() {},
      set fillStyle(value) {},
      get fillStyle() {
        return '';
      },
    };
  },
  addEventListener(type, fn) {
    this._handlers[type] = fn;
  },
  focus() {},
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.width, height: this.height };
  },
};

const elements = {
  screen: canvas,
  url: { value: process.argv[2] || 'ws://127.0.0.1:16080' },
  connect: {
    disabled: false,
    textContent: '',
    addEventListener(type, fn) {
      handlers[type] = fn;
    },
  },
  status: {
    textContent: '',
    classList: { toggle() {} },
  },
  stats: { textContent: '' },
};

globalThis.document = { getElementById: (id) => elements[id] };
globalThis.window = {
  addEventListener(type, fn) {
    windowHandlers[type] = fn;
  },
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.createImageBitmap = async (blob) => ({
  width: 64,
  height: 64,
  size: blob.size,
  close() {},
});

const sent = [];
const originalSend = WebSocket.prototype.send;
WebSocket.prototype.send = function send(data) {
  sent.push(new Uint8Array(data));
  return originalSend.call(this, data);
};

await import('../client-web/src/main.js');

await handlers.click();
assert.ok(elements.status.textContent.startsWith('已连接'), elements.status.textContent);
assert.ok(elements.status.textContent.includes('1280×720'), elements.status.textContent);
assert.equal(canvas.width, 1280);
assert.equal(canvas.height, 720);

await new Promise((resolve) => setTimeout(resolve, 1200));
assert.ok(frames.length > 0, 'no frames decoded');
assert.equal(frames[0].image.width, 1280);
assert.equal(frames[0].image.height, 720);
const pixels = new Uint32Array(frames[0].image.data.buffer);
const nonBlack = pixels.reduce((count, value) => count + (value !== 0 ? 1 : 0), 0);
assert.ok(nonBlack > 1000, `frame looks black (${nonBlack} non-zero pixels)`);
assert.ok(jpegFrames.length > 0, 'no Tight/JPEG rectangles decoded');

canvas._handlers.mousedown({ button: 0, clientX: 640, clientY: 360, preventDefault() {} });
windowHandlers.mouseup({ button: 0, clientX: 640, clientY: 360 });
canvas._handlers.keydown({ key: 'a', repeat: false, preventDefault() {} });
canvas._handlers.keyup({ key: 'a', preventDefault() {} });
await new Promise((resolve) => setTimeout(resolve, 100));

const pointer = sent.find((message) => message[0] === 5 && message.length === 6);
assert.ok(pointer, 'no PointerEvent sent');
assert.equal((pointer[2] << 8) | pointer[3], 640);
assert.equal((pointer[4] << 8) | pointer[5], 360);

const key = sent.find((message) => message[0] === 4 && message.length === 8);
assert.ok(key, 'no KeyEvent sent');
assert.equal(((key[4] << 24) | (key[5] << 16) | (key[6] << 8) | key[7]) >>> 0, 0x61);

console.log(
  `WEB CLIENT SMOKE TEST OK (raw=${frames.length}, jpeg=${jpegFrames.length}, sent=${sent.length})`,
);

await handlers.click(); // manual close
setTimeout(() => process.exit(0), 200);

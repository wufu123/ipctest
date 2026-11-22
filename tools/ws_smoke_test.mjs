#!/usr/bin/env node
// RFB 3.8 smoke test over WebSocket. Uses Node's built-in global WebSocket.

const url = process.argv[2] || 'ws://127.0.0.1:6080';

class ByteStream {
  constructor() {
    this.chunks = [];
    this.length = 0;
    this.waiters = [];
  }
  push(data) {
    this.chunks.push(data);
    this.length += data.length;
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
    return new Promise((resolve) => this.waiters.push({ size, resolve }));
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

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

async function main() {
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const stream = new ByteStream();
  socket.addEventListener('message', (event) => stream.push(new Uint8Array(event.data)));

  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('WebSocket connect failed')), { once: true });
  });

  const decoder = new TextDecoder();
  const version = decoder.decode(await stream.read(12));
  console.log('server version:', version.trim());
  socket.send(new TextEncoder().encode('RFB 003.008\n'));

  const count = (await stream.read(1))[0];
  const types = count ? await stream.read(count) : new Uint8Array();
  console.log('security types:', Array.from(types));
  if (!types.includes(1)) throw new Error('server does not offer None security');

  socket.send(new Uint8Array([1]));
  const result = u32(await stream.read(4), 0);
  console.log('security result:', result);
  if (result !== 0) throw new Error('security handshake failed');

  socket.send(new Uint8Array([1])); // shared

  const init = await stream.read(24);
  const width = u16(init, 0);
  const height = u16(init, 2);
  const nameLength = u32(init, 20);
  const name = decoder.decode(await stream.read(nameLength));
  console.log(`server init: ${width}x${height} name=${JSON.stringify(name)}`);

  const pf = new Uint8Array(20);
  pf[0] = 0;
  pf[4] = 32;
  pf[5] = 24;
  pf[7] = 1;
  pf[8] = 0; pf[9] = 255;
  pf[10] = 0; pf[11] = 255;
  pf[12] = 0; pf[13] = 255;
  pf[14] = 16;
  pf[15] = 8;
  socket.send(pf);

  const enc = new Uint8Array(8);
  enc[0] = 2;
  enc[3] = 1;
  socket.send(enc);

  const request = new Uint8Array(10);
  request[0] = 3;
  request[6] = width >> 8; request[7] = width & 255;
  request[8] = height >> 8; request[9] = height & 255;
  socket.send(request);

  const header = await stream.read(4);
  if (header[0] !== 0) throw new Error(`expected FramebufferUpdate, got ${header[0]}`);
  const rectCount = u16(header, 2);
  console.log('update rectangles:', rectCount);

  for (let i = 0; i < rectCount; i++) {
    const rect = await stream.read(12);
    const x = u16(rect, 0);
    const y = u16(rect, 2);
    const w = u16(rect, 4);
    const h = u16(rect, 6);
    const encoding = u32(rect, 8);
    console.log(`rect: ${x},${y} ${w}x${h} encoding=${encoding}`);
    if (encoding !== 0) throw new Error('expected Raw encoding');
    const pixels = await stream.read(w * h * 4);
    console.log('first pixel bytes (BGRX):', Array.from(pixels.slice(0, 4)));
  }

  console.log('WS SMOKE TEST OK');
  socket.close();
}

main().catch((error) => {
  console.error('WS SMOKE TEST FAILED:', error.message);
  process.exitCode = 1;
});

#!/usr/bin/env python3
"""M2 dirty-rectangle test.

Connects like a real RFB client, asks for a full frame once, then sends
incremental requests and verifies that:
  * updates may contain several rectangles or zero rectangles;
  * Raw and Tight/JPEG rectangles are both understood;
  * incremental traffic is far smaller than the full frame.
"""

import io
import socket
import struct
import sys

from PIL import Image


def recv_exact(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise EOFError("connection closed")
        data += chunk
    return data


def handshake(sock, width, height):
    assert recv_exact(sock, 12).startswith(b"RFB 003.")
    sock.sendall(b"RFB 003.008\n")
    count = recv_exact(sock, 1)[0]
    assert 1 in recv_exact(sock, count)
    sock.sendall(b"\x01")
    assert struct.unpack(">I", recv_exact(sock, 4))[0] == 0
    sock.sendall(b"\x01")
    init = recv_exact(sock, 24)
    name_len = struct.unpack(">I", init[20:24])[0]
    recv_exact(sock, name_len)

    pixel_format = bytes([32, 24, 0, 1]) + struct.pack(">HHH", 255, 255, 255)
    pixel_format += bytes([16, 8, 0, 0, 0, 0])
    sock.sendall(b"\x00\x00\x00\x00" + pixel_format)

    # Raw + Tight + JPEG quality level 5 (-27).
    encodings = [0, 7, -27]
    sock.sendall(
        b"\x02\x00"
        + struct.pack(">H", len(encodings))
        + b"".join(struct.pack(">i", encoding) for encoding in encodings)
    )


def read_compact_length(sock):
    value = 0
    shift = 0
    while True:
        byte = recv_exact(sock, 1)[0]
        value |= (byte & 0x7F) << shift
        shift += 7
        if not byte & 0x80:
            return value


def read_update(sock):
    header = recv_exact(sock, 4)
    assert header[0] == 0, "expected FramebufferUpdate"
    count = struct.unpack(">H", header[2:4])[0]
    payload = 0
    jpeg_rects = 0
    raw_rects = 0
    pixels = 0
    for _ in range(count):
        rect = recv_exact(sock, 12)
        x, y, w, h, encoding = struct.unpack(">HHHHi", rect)
        payload += 12
        if encoding == 0:
            data = recv_exact(sock, w * h * 4)
            payload += len(data)
            pixels += w * h
            raw_rects += 1
        elif encoding == 7:
            control = recv_exact(sock, 1)[0]
            assert control >> 4 == 9, f"expected Tight JPEG, control={control:#x}"
            length = read_compact_length(sock)
            jpeg = recv_exact(sock, length)
            payload += 1 + length
            image = Image.open(io.BytesIO(jpeg))
            image.load()
            assert image.format == "JPEG"
            assert image.size == (w, h), f"JPEG {image.size} != rect {(w, h)}"
            pixels += w * h
            jpeg_rects += 1
        else:
            raise AssertionError(f"unexpected encoding {encoding}")
    return count, payload + 4, raw_rects, jpeg_rects, pixels


def main():
    host = "127.0.0.1"
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5900
    requests = int(sys.argv[2]) if len(sys.argv) > 2 else 40

    sock = socket.create_connection((host, port), timeout=5)
    try:
        handshake(sock, 1280, 720)

        sock.sendall(b"\x03\x00" + struct.pack(">HHHH", 0, 0, 1280, 720))
        count, full_bytes, raw, jpeg, pixels = read_update(sock)
        print(f"full: rects={count} raw={raw} jpeg={jpeg} bytes={full_bytes} pixels={pixels}")
        assert raw == 1 and jpeg == 0, "first frame should be one Raw rectangle"

        incremental = []
        max_rects = 0
        jpeg_total = 0
        for _ in range(requests):
            sock.sendall(b"\x03\x01" + struct.pack(">HHHH", 0, 0, 1280, 720))
            count, payload, raw, jpeg, _ = read_update(sock)
            incremental.append(payload)
            max_rects = max(max_rects, count)
            jpeg_total += jpeg
            if count:
                assert raw + jpeg == count

        average = sum(incremental) / len(incremental)
        print(
            f"incremental: avg={average:.0f} bytes "
            f"max={max(incremental)} min={min(incremental)} max_rects={max_rects}"
        )
        ratio = average / full_bytes
        print(f"ratio vs full frame: {ratio * 100:.2f}% (jpeg rects={jpeg_total})")
        assert jpeg_total > 0, "no Tight/JPEG rectangle was sent"
        assert ratio < 0.10, "dirty rectangle detection did not reduce traffic enough"
        print("DIRTY RECT TEST OK")
    finally:
        sock.close()


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""RFCB 3.8 input probe: sends pointer/key events, then checks the framebuffer."""

import socket
import struct
import sys


def recv_exact(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise EOFError("connection closed")
        data += chunk
    return data


def handshake(sock):
    version = recv_exact(sock, 12)
    sock.sendall(b"RFB 003.008\n")
    count = recv_exact(sock, 1)[0]
    types = recv_exact(sock, count)
    assert 1 in types
    sock.sendall(b"\x01")
    assert struct.unpack(">I", recv_exact(sock, 4))[0] == 0
    sock.sendall(b"\x01")

    init = recv_exact(sock, 24)
    width, height = struct.unpack(">HH", init[:4])
    name_len = struct.unpack(">I", init[20:24])[0]
    recv_exact(sock, name_len)

    pixel_format = bytes([32, 24, 0, 1]) + struct.pack(">HHH", 255, 255, 255)
    pixel_format += bytes([16, 8, 0, 0, 0, 0])
    sock.sendall(b"\x00\x00\x00\x00" + pixel_format)
    sock.sendall(b"\x02\x00" + struct.pack(">H", 1) + struct.pack(">I", 0))
    return width, height


def read_frame(sock, width, height):
    sock.sendall(b"\x03\x00" + struct.pack(">HHHH", 0, 0, width, height))
    header = recv_exact(sock, 4)
    assert header[0] == 0
    rect_count = struct.unpack(">H", header[2:4])[0]
    assert rect_count == 1
    rect = recv_exact(sock, 12)
    _, _, rw, rh, encoding = struct.unpack(">HHHHi", rect)
    assert encoding == 0
    return rw, rh, recv_exact(sock, rw * rh * 4)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5900
    target_x = int(sys.argv[2]) if len(sys.argv) > 2 else 400
    target_y = int(sys.argv[3]) if len(sys.argv) > 3 else 300

    sock = socket.create_connection(("127.0.0.1", port), timeout=5)
    try:
        width, height = handshake(sock)
        print(f"framebuffer: {width}x{height}")

        # RFB PointerEvent: type=5, mask, x, y. Move to target.
        sock.sendall(bytes([5, 0]) + struct.pack(">HH", target_x, target_y))
        # RFB KeyEvent: type=4, down, 2 pad, keysym ('a' = 0x61).
        sock.sendall(bytes([4, 1, 0, 0]) + struct.pack(">I", 0x61))
        sock.sendall(bytes([4, 0, 0, 0]) + struct.pack(">I", 0x61))

        rw, rh, pixels = read_frame(sock, width, height)
        center = ((rh // 2) * rw + (rw // 2)) * 4
        print("center pixel BGRX:", list(pixels[center:center + 4]))
        print(f"INPUT PROBE OK (sent pointer {target_x},{target_y} and key 'a')")
    finally:
        sock.close()


if __name__ == "__main__":
    main()

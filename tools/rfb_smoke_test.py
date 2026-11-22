#!/usr/bin/env python3
"""RFB 3.8 smoke test: handshake + one Raw framebuffer update over TCP."""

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


def main():
    host = "127.0.0.1"
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5900

    sock = socket.create_connection((host, port), timeout=5)
    try:
        version = recv_exact(sock, 12)
        print("server version:", version.decode().strip())
        assert version.startswith(b"RFB 003."), version

        sock.sendall(b"RFB 003.008\n")

        count = recv_exact(sock, 1)[0]
        types = recv_exact(sock, count) if count else b""
        print("security types:", list(types))
        assert 1 in types, "None security is required for this test"

        sock.sendall(b"\x01")
        result = struct.unpack(">I", recv_exact(sock, 4))[0]
        print("security result:", result)
        assert result == 0

        sock.sendall(b"\x01")  # ClientInit: shared

        server_init = recv_exact(sock, 24)
        width, height = struct.unpack(">HH", server_init[:4])
        bpp = server_init[4]
        name_len = struct.unpack(">I", server_init[20:24])[0]
        name = recv_exact(sock, name_len)
        print("server init:", width, "x", height, "bpp", bpp, "name", name.decode())

        # SetPixelFormat: 32bpp, little-endian, RGB shifts 16/8/0.
        pixel_format = bytes([32, 24, 0, 1]) + struct.pack(">HHH", 255, 255, 255)
        pixel_format += bytes([16, 8, 0, 0, 0, 0])
        sock.sendall(b"\x00\x00\x00\x00" + pixel_format)

        # SetEncodings: Raw only.
        sock.sendall(b"\x02\x00" + struct.pack(">H", 1) + struct.pack(">I", 0))

        # FramebufferUpdateRequest: full screen, non-incremental.
        sock.sendall(b"\x03\x00" + struct.pack(">HHHH", 0, 0, width, height))

        header = recv_exact(sock, 4)
        assert header[0] == 0, "expected FramebufferUpdate"
        rect_count = struct.unpack(">H", header[2:4])[0]
        print("update rectangles:", rect_count)
        assert rect_count >= 1

        for _ in range(rect_count):
            rect = recv_exact(sock, 12)
            x, y, rw, rh, encoding = struct.unpack(">HHHHi", rect)
            print("rect:", x, y, rw, rh, "encoding", encoding)
            assert encoding == 0, "expected Raw encoding"
            pixels = recv_exact(sock, rw * rh * 4)
            print("first pixel bytes (BGRX):", list(pixels[:4]))

        print("SMOKE TEST OK")
    finally:
        sock.close()


if __name__ == "__main__":
    main()

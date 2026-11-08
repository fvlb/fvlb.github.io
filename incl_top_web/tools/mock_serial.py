#!/usr/bin/env python3
"""External mock of the inclinometer over a virtual serial port (pty).

Speaks the same protocol as the firmware / the built-in browser mock:
  - telemetry:  25 binary bytes (CRC8) + CRLF, ~10 Hz
  - screen mode: 32 text chars + '%%'
  - commands:   AA cmd d0..d3 cs, cs = (0x0F + sum(bytes0..5)) & 0xFF
                100..123 write coef, 200 echo, 201 apply, 210 save, ...

Usage:
  python3 mock_serial.py            # prints the pty path, e.g. /dev/pts/3
  python3 mock_serial.py --socat    # additionally prints a socat command to
                                    # expose it as /tmp/incl_tty (virtual COM)

The pty can be opened by any serial terminal (pyserial, minicom, socat) or -
on Linux - possibly picked by the browser's Web Serial port chooser.
"""
import argparse
import math
import os
import pty
import random
import select
import struct
import sys
import time

MAGN_ANGLE = 70.0


def crc8(data: bytes) -> int:
    crc = (0xFF ^ data[0]) & 0xFF
    poly = 0x31
    for _ in range(8):
        crc = ((crc << 1) ^ poly) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    for b in data[1:]:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ poly) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def i16(v):
    return max(-32768, min(32767, int(round(v))))


class Mock:
    def __init__(self):
        self.a0 = 0.0
        self.incl = 2.0
        self.roll = 0.0
        self.mode = "screen"
        self.noise = 2.0
        self.res = self.res1 = self.res2 = 0
        self.coef = [0.0] * 24
        self.coef[0] = self.coef[5] = self.coef[10] = 1.0
        self.dist = [[1.06, 0.03, -0.02],
                     [0.02, 0.97, 0.04],
                     [-0.03, 0.01, 1.04]]
        self.off = [120.0, -85.0, 60.0]
        self.mag_scale = 8000.0
        self.rxb = bytearray()

    # -- physics ------------------------------------------------------
    def theoretical(self, a0, incl, kr):
        defx = math.cos(math.radians(MAGN_ANGLE))
        defz = math.sin(math.radians(MAGN_ANGLE))
        cm = -a0
        hx = defx * math.cos(math.radians(cm))
        hy = -defx * math.sin(math.radians(cm))
        t = hx * math.cos(math.radians(incl)) - defz * math.sin(math.radians(incl))
        hz = hx * math.sin(math.radians(incl)) + defz * math.cos(math.radians(incl))
        hx = t
        t = hx * math.cos(math.radians(kr)) + hy * math.sin(math.radians(kr))
        hy = -hx * math.sin(math.radians(kr)) + hy * math.cos(math.radians(kr))
        return t, hy, hz

    def telemetry(self) -> bytes:
        self.a0 = (self.a0 + 0.6) % 360
        self.incl = 2 + 5 * abs(math.sin(math.radians(self.a0 * 2)))
        self.roll = (self.roll + 0.35) % 360  # поворот корпуса: 0..359
        incl = max(0.0, self.incl)
        roll = self.roll % 360
        kr = -roll

        g = 2048
        ax = g * math.sin(math.radians(incl)) * math.cos(math.radians(kr))
        ay = -g * math.sin(math.radians(incl)) * math.sin(math.radians(kr))
        az = -g * math.cos(math.radians(incl))

        th = self.theoretical(self.a0, incl, kr)
        m = [self.mag_scale * sum(self.dist[i][j] * th[j] for j in range(3)) + self.off[i]
             for i in range(3)]
        n = self.noise
        body = struct.pack(
            ">6h3h3h",
            i16(m[0] + random.gauss(0, n)), i16(m[1] + random.gauss(0, n)),
            i16(m[2] + random.gauss(0, n)),
            i16(self.a0 * 10), i16(incl * 100), i16(roll * 10),
            i16(ax + random.gauss(0, n * 4)), i16(ay + random.gauss(0, n * 4)),
            i16(az + random.gauss(0, n * 4)),
            i16(self.res), i16(self.res1), i16(self.res2))
        return body + bytes([crc8(body)]) + b"\r\n"

    def display(self) -> bytes:
        l1 = f"a={self.a0:5.1f} P={self.incl:4.1f}"
        l2 = f"R={self.roll:4.1f} mode={self.mode}"
        s = (l1[:16].ljust(16) + l2[:16].ljust(16)).encode("latin-1")
        return s + b"%%"

    # -- commands -----------------------------------------------------
    def command(self, b: bytes):
        if b[0] == 0x2A:  # '*'
            if b[1] == 0x58:
                self.mode = "data"
            elif b[1] == 0x24:
                self.a0 = 0.0
            return
        cs = 0x0F
        for x in b[:6]:
            cs = (cs + x) & 0xFF
        if b[0] != 0xAA or cs != b[6]:
            self.res = 777
            return
        cmd = b[1]
        w0 = struct.unpack("<h", bytes(b[2:4]))[0]
        if 100 <= cmd <= 123:
            self.coef[cmd - 100] = struct.unpack("<f", bytes(b[2:6]))[0]
            self.res = (self.res + 1) & 0xFFFF
            return
        if cmd == 200:
            self.res = w0 & 0xFFFF
        elif cmd == 201:
            self.res = 201
        elif cmd == 202:
            self.res = 202
        elif cmd == 210:
            self.res = 210
        elif cmd == 211:
            self.res = 211
        elif cmd == 215:
            idx = w0
            if 0 <= idx < 24:
                w = struct.unpack("<HH", struct.pack("<f", self.coef[idx]))
                self.res = idx + 100
                self.res1, self.res2 = w
        else:
            self.res = 777

    def feed(self, data: bytes):
        self.rxb += data
        while len(self.rxb) >= 7:
            self.command(bytes(self.rxb[:7]))
            del self.rxb[:7]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--socat", action="store_true",
                    help="print a socat command for a stable /tmp/incl_tty alias")
    args = ap.parse_args()

    master, slave = pty.openpty()
    tty = os.ttyname(slave)
    print(f"virtual serial port: {tty}", flush=True)
    if args.socat:
        print(f"socat pty,link=/tmp/incl_tty,raw,echo=0 {tty}", flush=True)

    mock = Mock()
    last_tx = time.time()
    try:
        while True:
            r, _, _ = select.select([master], [], [], 0.05)
            if r:
                try:
                    data = os.read(master, 256)
                except OSError:
                    break
                if data:
                    mock.feed(data)
            now = time.time()
            if now - last_tx >= 0.1:
                last_tx = now
                out = mock.telemetry() if mock.mode == "data" else mock.display()
                os.write(master, out)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

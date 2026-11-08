// Protocol layer: CRC8, telemetry frames, commands.
// Ported from uMain.pas (crc8forString, Srl1RxData, sendCmd/sendCmd2).
//
// Device -> host binary frame: 25 bytes + CRLF
//   [0..1]  mag x  int16 BE        [12..13] acc x int16 BE
//   [2..3]  mag y  int16 BE        [14..15] acc y int16 BE
//   [4..5]  mag z  int16 BE        [16..17] acc z int16 BE
//   [6..7]  heading 0.1 deg        [18..19] res
//   [8..9]  incl 0.01 deg          [20..21] res1
//   [10..11] roll 0.1 deg          [22..23] res2
//   [24]    CRC8 over bytes 0..23
//
// Display ("screen") frame: 32 text chars + '%%' (2 x 16-char lines).
//
// Host -> device command: 7 bytes
//   [0]=0xAA  [1]=cmd  [2..5]=data (float32 LE or int16 LE x2)  [6]=checksum
//   checksum = (0x0F + sum(bytes 0..5)) & 0xFF

(function (global) {
  'use strict';

  var CRC8_TABLE = [
    0x00, 0x31, 0x62, 0x53, 0xC4, 0xF5, 0xA6, 0x97, 0xB9, 0x88, 0xDB, 0xEA, 0x7D, 0x4C, 0x1F, 0x2E,
    0x43, 0x72, 0x21, 0x10, 0x87, 0xB6, 0xE5, 0xD4, 0xFA, 0xCB, 0x98, 0xA9, 0x3E, 0x0F, 0x5C, 0x6D,
    0x86, 0xB7, 0xE4, 0xD5, 0x42, 0x73, 0x20, 0x11, 0x3F, 0x0E, 0x5D, 0x6C, 0xFB, 0xCA, 0x99, 0xA8,
    0xC5, 0xF4, 0xA7, 0x96, 0x01, 0x30, 0x63, 0x52, 0x7C, 0x4D, 0x1E, 0x2F, 0xB8, 0x89, 0xDA, 0xEB,
    0x3D, 0x0C, 0x5F, 0x6E, 0xF9, 0xC8, 0x9B, 0xAA, 0x84, 0xB5, 0xE6, 0xD7, 0x40, 0x71, 0x22, 0x13,
    0x7E, 0x4F, 0x1C, 0x2D, 0xBA, 0x8B, 0xD8, 0xE9, 0xC7, 0xF6, 0xA5, 0x94, 0x03, 0x32, 0x61, 0x50,
    0xBB, 0x8A, 0xD9, 0xE8, 0x7F, 0x4E, 0x1D, 0x2C, 0x02, 0x33, 0x60, 0x51, 0xC6, 0xF7, 0xA4, 0x95,
    0xF8, 0xC9, 0x9A, 0xAB, 0x3C, 0x0D, 0x5E, 0x6F, 0x41, 0x70, 0x23, 0x12, 0x85, 0xB4, 0xE7, 0xD6,
    0x7A, 0x4B, 0x18, 0x29, 0xBE, 0x8F, 0xDC, 0xED, 0xC3, 0xF2, 0xA1, 0x90, 0x07, 0x36, 0x65, 0x54,
    0x39, 0x08, 0x5B, 0x6A, 0xFD, 0xCC, 0x9F, 0xAE, 0x80, 0xB1, 0xE2, 0xD3, 0x44, 0x75, 0x26, 0x17,
    0xFC, 0xCD, 0x9E, 0xAF, 0x38, 0x09, 0x5A, 0x6B, 0x45, 0x74, 0x27, 0x16, 0x81, 0xB0, 0xE3, 0xD2,
    0xBF, 0x8E, 0xDD, 0xEC, 0x7B, 0x4A, 0x19, 0x28, 0x06, 0x37, 0x64, 0x55, 0xC2, 0xF3, 0xA0, 0x91,
    0x47, 0x76, 0x25, 0x14, 0x83, 0xB2, 0xE1, 0xD0, 0xFE, 0xCF, 0x9C, 0xAD, 0x3A, 0x0B, 0x58, 0x69,
    0x04, 0x35, 0x66, 0x57, 0xC0, 0xF1, 0xA2, 0x93, 0xBD, 0x8C, 0xDF, 0xEE, 0x79, 0x48, 0x1B, 0x2A,
    0xC1, 0xF0, 0xA3, 0x92, 0x05, 0x34, 0x67, 0x56, 0x78, 0x49, 0x1A, 0x2B, 0xBC, 0x8D, 0xDE, 0xEF,
    0x82, 0xB3, 0xE0, 0xD1, 0x46, 0x77, 0x24, 0x15, 0x3B, 0x0A, 0x59, 0x68, 0xFF, 0xCE, 0x9D, 0xAC
  ];

  // Poly 0x31 (x^8+x^5+x^4+1), init 0xFF, no reflect, no xorout.
  function crc8(bytes, off, cnt) {
    var crc = CRC8_TABLE[(0xFF ^ bytes[off]) & 0xFF];
    for (var i = 1; i < cnt; i++) {
      crc = CRC8_TABLE[(crc ^ bytes[off + i]) & 0xFF];
    }
    return crc;
  }

  function i16be(b, off) {
    var v = (b[off] << 8) | b[off + 1];
    return v > 0x7FFF ? v - 0x10000 : v;
  }

  function putI16be(b, off, v) {
    v = Math.round(v);
    if (v > 32767) v = 32767;
    if (v < -32768) v = -32768;
    if (v < 0) v += 0x10000;
    b[off] = (v >> 8) & 0xFF;
    b[off + 1] = v & 0xFF;
  }

  var FRAME_LEN = 25;   // payload + crc
  var FRAME_TAIL = 2;   // CRLF

  // Parse one telemetry frame (25 bytes) -> object, or null on CRC error.
  function parseFrame(b, off) {
    if (crc8(b, off, 24) !== b[off + 24]) return null;
    return {
      magX: i16be(b, off + 0),
      magY: i16be(b, off + 2),
      magZ: i16be(b, off + 4),
      heading: i16be(b, off + 6) / 10,
      incl: i16be(b, off + 8) / 100,
      roll: i16be(b, off + 10) / 10,
      accX: i16be(b, off + 12),
      accY: i16be(b, off + 14),
      accZ: i16be(b, off + 16),
      res: i16be(b, off + 18),
      res1: i16be(b, off + 20),
      res2: i16be(b, off + 22)
    };
  }

  // Build a telemetry frame from the field values -> Uint8Array(27) incl. CRLF.
  function buildFrame(f) {
    var b = new Uint8Array(FRAME_LEN + FRAME_TAIL);
    putI16be(b, 0, f.magX);
    putI16be(b, 2, f.magY);
    putI16be(b, 4, f.magZ);
    putI16be(b, 6, Math.round(f.heading * 10));
    putI16be(b, 8, Math.round(f.incl * 100));
    putI16be(b, 10, Math.round(f.roll * 10));
    putI16be(b, 12, f.accX);
    putI16be(b, 14, f.accY);
    putI16be(b, 16, f.accZ);
    putI16be(b, 18, f.res | 0);
    putI16be(b, 20, f.res1 | 0);
    putI16be(b, 22, f.res2 | 0);
    b[24] = crc8(b, 0, 24);
    b[25] = 0x0D;
    b[26] = 0x0A;
    return b;
  }

  // Build a 34-byte display frame from two 16-char lines.
  function buildDisplayFrame(line1, line2) {
    var b = new Uint8Array(34);
    var s = (line1 || '').toString().padEnd(16, ' ').slice(0, 16) +
            (line2 || '').toString().padEnd(16, ' ').slice(0, 16);
    for (var i = 0; i < 32; i++) {
      var c = s.charCodeAt(i);
      b[i] = (c >= 0x20 && c < 0x100) ? c : 0x20;
    }
    b[32] = 0x25;
    b[33] = 0x25;
    return b;
  }

  // Command checksum: (0x0F + sum of bytes 0..5) & 0xFF.
  function cmdChecksum(b) {
    var cs = 0x0F;
    for (var i = 0; i < 6; i++) cs = (cs + b[i]) & 0xFF;
    return cs;
  }

  // Build a 7-byte command; data = float (as f32 LE) or two int16 LE words.
  function buildCommand(cmdType, cmdAddr, dataBytes) {
    var b = new Uint8Array(7);
    b[0] = cmdType & 0xFF;
    b[1] = cmdAddr & 0xFF;
    for (var i = 0; i < 4; i++) b[2 + i] = dataBytes[i] & 0xFF;
    b[6] = cmdChecksum(b);
    return b;
  }

  function floatToLeBytes(f) {
    var buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, f, true);
    return new Uint8Array(buf);
  }

  function leBytesToFloat(b, off) {
    return new DataView(b.buffer, b.byteOffset + off, 4).getFloat32(0, true);
  }

  function wordsToLeBytes(w1, w2) {
    return new Uint8Array([w1 & 0xFF, (w1 >> 8) & 0xFF, w2 & 0xFF, (w2 >> 8) & 0xFF]);
  }

  function leBytesToWords(b, off) {
    return [
      (b[off] | (b[off + 1] << 8)) & 0xFFFF,
      (b[off + 2] | (b[off + 3] << 8)) & 0xFFFF
    ];
  }

  // Incremental stream parser: feeds bytes, emits {type:'frame'|'display', ...}.
  function StreamParser(onFrame, onDisplay, onBadCrc) {
    var buf = new Uint8Array(4096);
    var len = 0;

    function compact() {
      if (len > 2048) {
        buf.copyWithin(0, len - 1024);
        len = 1024;
      }
    }

    this.feed = function (data) {
      if (len + data.length > buf.length) {
        var nb = new Uint8Array(Math.max(buf.length * 2, len + data.length));
        nb.set(buf.subarray(0, len));
        buf = nb;
      }
      buf.set(data, len);
      len += data.length;

      var progress = true;
      while (progress) {
        progress = false;

        // display frame: 32 text chars + '%%'
        for (var i = 33; i < len; i++) {
          if (buf[i - 1] === 0x25 && buf[i] === 0x25) {
            var text = '';
            for (var k = i - 33; k < i - 1; k++) {
              text += String.fromCharCode(buf[k]);
            }
            if (onDisplay) onDisplay(text.slice(0, 16), text.slice(16, 32));
            buf.copyWithin(0, i + 1);
            len -= i + 1;
            progress = true;
            break;
          }
        }
        if (progress) continue;

        // binary frame: 25 bytes + CRLF
        for (var i = FRAME_LEN + 1; i < len; i++) {
          if (buf[i - 1] === 0x0D && buf[i] === 0x0A) {
            var off = i - FRAME_LEN - 1;
            var f = parseFrame(buf, off);
            if (f) {
              if (onFrame) onFrame(f);
              buf.copyWithin(0, i + 1);
              len -= i + 1;
              progress = true;
            } else {
              if (onBadCrc) {
                onBadCrc(buf.subarray(off, off + FRAME_LEN + FRAME_TAIL));
              }
              // skip one byte and rescan (stray 0x0D 0x0A inside data)
              buf.copyWithin(0, off + 1);
              len -= off + 1;
              progress = true;
            }
            break;
          }
        }
      }
      compact();
    };

    this.reset = function () { len = 0; };

    this.hexTail = function (n) {
      var out = [];
      var start = Math.max(0, len - (n || 32));
      for (var i = start; i < len; i++) {
        out.push(buf[i].toString(16).toUpperCase().padStart(2, '0'));
      }
      return out.join(' ');
    };
  }

  global.Protocol = {
    crc8: crc8,
    parseFrame: parseFrame,
    buildFrame: buildFrame,
    buildDisplayFrame: buildDisplayFrame,
    buildCommand: buildCommand,
    cmdChecksum: cmdChecksum,
    floatToLeBytes: floatToLeBytes,
    leBytesToFloat: leBytesToFloat,
    wordsToLeBytes: wordsToLeBytes,
    leBytesToWords: leBytesToWords,
    StreamParser: StreamParser,
    CMD: {
      HDR: 0xAA,
      WRITE_COEF: 100,  // 100..123 write coefficient (float LE)
      ECHO: 200,
      APPLY: 201,
      READ_BUF: 202,
      SAVE: 210,
      LOAD: 211,
      READ_COEF: 215,
      BAD: 777
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);

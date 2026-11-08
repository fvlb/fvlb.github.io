// Core tests: protocol, mock device, WASM/JS calibration math, Excel I/O.
// Run: node tests/test_core.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');

// load browser-style modules into globalThis (XLSX first - xlsio captures it)
global.XLSX = require(path.join(ROOT, 'vendor/xlsx.full.min.js'));
for (const f of ['js/calc-wasm.js', 'js/protocol.js', 'js/avg.js', 'js/colors.js',
                 'js/mockdevice.js', 'js/serial.js', 'js/ble.js',
                 'js/calc.js', 'js/xlsio.js']) {
  // eslint-disable-next-line no-eval
  eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
}

const P = global.Protocol;
const tests = [];
let passed = 0, failed = 0;
function ok(name, fn) { tests.push([name, fn]); }

// ---------------- CRC8 ----------------
ok('crc8 control vector 31 32 33 34 35 -> 9D', () => {
  const b = new Uint8Array([0x31, 0x32, 0x33, 0x34, 0x35]);
  assert.strictEqual(P.crc8(b, 0, 5), 0x9D);
});

ok('crc8 matches firmware table for random buffers', () => {
  for (let t = 0; t < 200; t++) {
    const n = 1 + Math.floor(Math.random() * 30);
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256);
    // bitwise reference: poly 0x31, init 0xFF, no reflect, no xorout
    let crc = 0xFF;
    for (const x of b) {
      crc ^= x;
      for (let k = 0; k < 8; k++) crc = (crc & 0x80) ? ((crc << 1) ^ 0x31) & 0xFF : (crc << 1) & 0xFF;
    }
    assert.strictEqual(P.crc8(b, 0, n), crc);
  }
});

// ---------------- frames ----------------
ok('frame build/parse round-trip', () => {
  const f = { magX: -1234, magY: 2222, magZ: -300, heading: 359.9, incl: -12.34,
              roll: 6.7, accX: 120, accY: -5, accZ: -2040, res: 201, res1: -7, res2: 30000 };
  const b = P.buildFrame(f);
  assert.strictEqual(b.length, 27);
  assert.strictEqual(b[25], 0x0D);
  assert.strictEqual(b[26], 0x0A);
  const r = P.parseFrame(b, 0);
  for (const k of Object.keys(f)) assert.strictEqual(r[k], f[k], k);
});

ok('parseFrame rejects bad CRC', () => {
  const b = P.buildFrame({ magX: 1, magY: 2, magZ: 3, heading: 0, incl: 0, roll: 0,
                           accX: 0, accY: 0, accZ: -2048, res: 0, res1: 0, res2: 0 });
  b[3] ^= 0xFF;
  assert.strictEqual(P.parseFrame(b, 0), null);
});

ok('StreamParser reassembles fragmented frames and ignores noise', () => {
  const frames = [];
  const sp = new P.StreamParser(f => frames.push(f), null, null);
  const good = [];
  for (let i = 0; i < 5; i++) {
    good.push(P.buildFrame({ magX: i * 111, magY: -i, magZ: i, heading: i, incl: i / 2,
                             roll: -i, accX: i, accY: i, accZ: -2040, res: 7, res1: 8, res2: 9 }));
  }
  let stream = new Uint8Array(0);
  for (const g of good) {
    stream = Uint8Array.from([...stream, 0xDE, 0xAD, ...g]); // noise between frames
  }
  // feed in random chunks
  let pos = 0;
  while (pos < stream.length) {
    const n = 1 + Math.floor(Math.random() * 7);
    sp.feed(stream.subarray(pos, pos + n));
    pos += n;
  }
  assert.strictEqual(frames.length, 5);
  for (let i = 0; i < 5; i++) assert.strictEqual(frames[i].magX, i * 111);
});

ok('StreamParser extracts display frames', () => {
  const lines = [];
  const sp = new P.StreamParser(null, (a, b) => lines.push([a, b]), null);
  const d = P.buildDisplayFrame('hello', 'world');
  sp.feed(Uint8Array.from([...d, ...P.buildDisplayFrame('line2', 'x')]));
  assert.deepStrictEqual(lines, [['hello           ', 'world           '],
                                 ['line2           ', 'x               ']]);
});

// ---------------- commands ----------------
ok('command checksum = 0x0F + sum', () => {
  const b = P.buildCommand(0xAA, 200, P.wordsToLeBytes(1234, 5678));
  assert.strictEqual(b.length, 7);
  assert.strictEqual(b[6], (0x0F + 0xAA + 200 + b[2] + b[3] + b[4] + b[5]) & 0xFF);
  const f = P.buildCommand(0xAA, 100, P.floatToLeBytes(1.5));
  const back = P.leBytesToFloat(f, 2);
  assert.strictEqual(back, 1.5);
});

// ---------------- mock device ----------------
ok('mock device responds to commands (echo, coef write/read, save)', () => {
  const dev = new MockDevice();
  dev.write(P.buildCommand(0xAA, 200, P.wordsToLeBytes(4321, 5678)));
  assert.strictEqual(dev.res, 4321);
  dev.write(P.buildCommand(0xAA, 210, new Uint8Array(4)));
  assert.strictEqual(dev.res, 210);
  dev.write(P.buildCommand(0xAA, 105, P.floatToLeBytes(-2.5e-3)));
  dev.write(P.buildCommand(0xAA, 215, P.wordsToLeBytes(5, 0)));
  assert.strictEqual(dev.res, 105);
  const f32 = new DataView(new ArrayBuffer(4));
  f32.setUint16(0, dev.res1, true);
  f32.setUint16(2, dev.res2, true);
  assert.strictEqual(f32.getFloat32(0, true), Math.fround(-2.5e-3));
  // bad checksum -> CMD_BAD
  const bad = P.buildCommand(0xAA, 200, new Uint8Array(4));
  bad[6] ^= 0x55;
  dev.write(bad);
  assert.strictEqual(dev.res, 777);
});

ok('mock device emits valid telemetry and display frames', () => {
  const dev = new MockDevice();
  const frames = [];
  const sp = new P.StreamParser(f => frames.push(f), null, () => { throw new Error('bad crc'); });
  dev.onOut = b => sp.feed(b);
  dev.mode = 'data';
  for (let i = 0; i < 30; i++) dev.tick(100);
  assert.ok(frames.length >= 25, 'got ' + frames.length);
  assert.ok(Math.abs(frames[0].accZ) > 1500);
  dev.mode = 'screen';
  let disp = 0;
  dev.onOut = b => { disp += b.length; };
  dev.tick(1000);
  assert.ok(disp > 0);
});

// ---------------- BLE (Nordic UART) ----------------
ok('BLE: GATT chunking splits and preserves the byte stream', () => {
  const frame = P.buildFrame({ magX: 1, magY: 2, magZ: 3, heading: 4, incl: 5,
                               roll: 6, accX: 7, accY: 8, accZ: -2048,
                               res: 201, res1: 2, res2: 3 }); // 27 bytes
  const chunks = Transports.bleChunk(frame);
  assert.ok(chunks.length >= 2, 'expected >1 chunk, got ' + chunks.length);
  for (const c of chunks) assert.ok(c.length <= 20);
  const joined = Uint8Array.from(chunks.flatMap(c => [...c]));
  assert.deepStrictEqual([...joined], [...frame]);
  // 7-byte commands fit a single write
  const cmd = P.buildCommand(0xAA, 200, P.wordsToLeBytes(1, 2));
  assert.strictEqual(Transports.bleChunk(cmd).length, 1);
});

ok('BLE: NUS/FFE0 UUIDs and browser-support guard', () => {
  assert.strictEqual(Transports.NUS_SERVICE, '6e400001-b5a3-f393-e0a9-e50e24dcca9e');
  assert.strictEqual(Transports.FFE0_SERVICE, '0000ffe0-0000-1000-8000-00805f9b34fb');
  assert.strictEqual(typeof Transports.BlePort, 'function');
  assert.strictEqual(Transports.bleSupported(), false); // no navigator.bluetooth in node
  // requestBleDevice must be callable and reject gracefully without the API
  assert.strictEqual(typeof Transports.requestBleDevice, 'function');
});

ok('поворот корпуса (Корпус) всегда 0..359 — положительный', () => {
  const dev = new MockDevice();
  dev.noise = 0;
  dev.distortion = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  dev.offset = [0, 0, 0];
  const rolls = [0, 90, 180, 270, 350, 10, 200, 120, 300, 45, 250, 355];
  const pts = [];
  for (let i = 0; i < rolls.length; i++) {
    const a0 = i * 30;
    const incl = 5 + 10 * Math.abs(Math.sin(0.9 * (i + 1)));
    const s = dev.samplePoint(a0, incl, rolls[i]);
    pts.push([s.mag[0], s.mag[1], s.mag[2], s.acc[0], s.acc[1], s.acc[2], a0, 0, 0, 0, 0]);
  }
  const res = Calc.run(pts, false);
  assert.strictEqual(res.res, 1);
  for (let i = 0; i < pts.length; i++) {
    assert.ok(pts[i][7] >= 0 && pts[i][7] < 360, 'out of range: ' + pts[i][7]);
    assert.ok(Math.abs(angDiffDeg(pts[i][7], rolls[i])) < 0.5,
      'roll ' + i + ': ' + pts[i][7] + ' vs ' + rolls[i]);
  }
  // the mock frame roll is normalized too (old signed convention wraps)
  dev.autoRotate = false;
  dev.roll = -10;
  dev.incl = 5;
  const f = P.parseFrame(dev._makeFrame(), 0);
  assert.ok(f.roll >= 0 && f.roll < 360, 'frame roll ' + f.roll);
  assert.ok(Math.abs(angDiffDeg(f.roll, 350)) < 0.2, 'frame roll ' + f.roll);
});

// ---------------- calibration math ----------------
function generatePoints(dev, n) {
  // deterministic poses covering the 66-point table pattern
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a0 = (i * 360 / n) % 360;
    const incl = 2 + 10 * Math.abs(Math.sin(0.7 * (i + 1)));
    const roll = 9 * Math.cos(0.53 * (i + 1) + 1);
    const s = dev.samplePoint(a0, incl, roll);
    pts.push([s.mag[0], s.mag[1], s.mag[2], s.acc[0], s.acc[1], s.acc[2], a0, 0, 0, 0, 0]);
  }
  return pts;
}

const RAD = 180 / Math.PI;
function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}
function angDiffDeg(a, b) {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

// The magnetometer and the accelerometer share one PCB rigidly fixed in
// the tube body: body rotation (крен around the tube axis) must turn BOTH
// sensors by the same angle, while azimuth (rotation around the vertical)
// turns only the magnetometer.
ok('single PCB: body rotation turns BOTH sensors by the same angle', () => {
  const dev = new MockDevice();
  dev.noise = 0;
  // ideal sensor (no cross-axis distortion) to test the geometric law exactly
  dev.distortion = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  dev.offset = [0, 0, 0];
  const a = dev.samplePoint(90, 10, 0);
  const b = dev.samplePoint(90, 10, 25);
  // z axes are along the tube: invariant under body rotation
  assert.strictEqual(a.acc[2], b.acc[2], 'acc z must not change');
  assert.strictEqual(a.mag[2], b.mag[2], 'mag z must not change');
  // x/y components of BOTH sensors rotate
  assert.notStrictEqual(a.acc[0], b.acc[0]);
  assert.notStrictEqual(a.acc[1], b.acc[1]);
  assert.notStrictEqual(a.mag[0], b.mag[0]);
  assert.notStrictEqual(a.mag[1], b.mag[1]);
  // ...and by exactly the same angle (one rigid PCB).
  // tolerance = int16 rounding of the mock outputs (~0.03 deg per LSB)
  const da = Math.atan2(b.acc[1], b.acc[0]) - Math.atan2(a.acc[1], a.acc[0]);
  const dm = Math.atan2(b.mag[1], b.mag[0]) - Math.atan2(a.mag[1], a.mag[0]);
  assert.ok(Math.abs(angDiff(da, dm)) < 2e-3, 'rotation angles differ: ' + angDiff(da, dm));
});

ok('single PCB: azimuth turns ONLY the magnetometer', () => {
  const dev = new MockDevice();
  dev.noise = 0;
  const a = dev.samplePoint(30, 12, 7);
  const b = dev.samplePoint(200, 12, 7);
  assert.deepStrictEqual(a.acc, b.acc, 'gravity does not depend on azimuth');
  assert.notStrictEqual(a.mag[0], b.mag[0]);
  assert.notStrictEqual(a.mag[1], b.mag[1]);
  assert.notStrictEqual(a.mag[2], b.mag[2]);
});

ok('calibration derotates body roll via the accelerometer angle alone', () => {
  const dev = new MockDevice();
  dev.noise = 0;
  const rolls = [];
  const pts = [];
  for (let i = 0; i < 24; i++) {
    const a0 = (i * 15) % 360;
    const incl = 3 + 9 * Math.abs(Math.sin(0.9 * (i + 1)));
    const roll = (i % 2 ? -1 : 1) * (5 + 10 * (i % 5)); // strong roll variation
    rolls.push(roll);
    const s = dev.samplePoint(a0, incl, roll);
    pts.push([s.mag[0], s.mag[1], s.mag[2], s.acc[0], s.acc[1], s.acc[2], a0, 0, 0, 0, 0]);
  }
  const res = Calc.run(pts, false);
  assert.strictEqual(res.res, 1);
  for (let i = 0; i < pts.length; i++) {
    // "Корпус" column recovers the PCB rotation from gravity (x/y accel);
    // tolerance set by int16 quantization of the small horizontal accel.
    // Output is 0..359 (mod 360) vs the signed test values.
    assert.ok(Math.abs(angDiffDeg(pts[i][7], rolls[i])) < 0.3,
      'roll ' + i + ': ' + pts[i][7] + ' vs ' + rolls[i]);
  }
  const maxErr = Math.max(...pts.map(p => Math.abs(p[10])));
  assert.ok(maxErr < 0.5, 'max azimuth err ' + maxErr);
});

ok('WASM calc recovers mock distortion (errors realistic)', () => {
  const dev = new MockDevice();
  dev.noise = 0;
  const pts = generatePoints(dev, 42);
  const res = Calc.run(pts, false);
  assert.strictEqual(res.res, 1);
  // noiseless: only int16 quantization limits the accuracy
  const maxErr = Math.max(...pts.map(p => Math.abs(p[10])));
  assert.ok(maxErr < 0.5, 'max azimuth err ' + maxErr);

  // with sensor noise: same 1-3 deg level as the real device data
  const dev2 = new MockDevice();
  dev2.noise = 1;
  const pts2 = generatePoints(dev2, 42);
  assert.strictEqual(Calc.run(pts2, false).res, 1);
  const errs = pts2.map(p => Math.abs(p[10])).sort((a, b) => a - b);
  assert.ok(errs[21] < 1.5, 'median err ' + errs[21]);
  assert.ok(errs[41] < 6, 'max err ' + errs[41]);
});

ok('WASM and JS fallback agree', () => {
  assert.ok(Calc.isWasm(), 'wasm should be loaded');
  const dev = new MockDevice();
  dev.noise = 1;
  const a = generatePoints(dev, 30);
  const b = a.map(p => p.slice());
  const ra = Calc.run(a, false);
  // force JS path by temporarily hiding wasm
  const w = Calc.isWasm();
  const ra2 = (function () {
    const saved = global.Calc;
    // run JS implementation directly via a fresh eval scope
    eval(fs.readFileSync(path.join(ROOT, 'js/calc.js'), 'utf8'));
    const r = global.Calc.run(b, false);
    global.Calc = saved;
    return r;
  })();
  assert.strictEqual(ra.res, ra2.res);
  for (let i = 0; i < 24; i++) {
    assert.ok(Math.abs(ra.coefs[i] - ra2.coefs[i]) < 1e-6 * (1 + Math.abs(ra.coefs[i])),
      'coef ' + i + ' ' + ra.coefs[i] + ' vs ' + ra2.coefs[i]);
  }
  for (let i = 0; i < 30; i++) {
    assert.ok(Math.abs(a[i][10] - b[i][10]) < 1e-6, 'err mismatch row ' + i);
  }
});

ok('WASM regression vs original Lazarus output (2023-08-11-12345.xls)', () => {
  const XLSX = global.XLSX;
  const f = path.join(ROOT, '..', 'incl_gui', 'Incl_Top_1', '2023-08-11-12345.xls');
  const wb = XLSX.read(fs.readFileSync(f), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
  const coefRows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[1]], { header: 1, raw: true });

  const pts = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row[1] === undefined || row[1] === null || row[1] === '') continue;
    pts.push([+row[1], +row[2], +row[3], +row[4], +row[5], +row[6], +row[7], 0, 0, 0, 0]);
  }
  const res = Calc.run(pts, false);
  assert.strictEqual(res.res, 1);

  // compare computed incl/roll/err with the values the Pascal program wrote
  for (let i = 0; i < pts.length; i++) {
    const row = rows.filter(r => r[1] != null && r[1] !== '')[i + 1];
    assert.ok(Math.abs(pts[i][8] - row[8]) < 1e-6, 'incl row ' + i);
    // the original stored roll signed (-178..123), we output 0..359
    assert.ok(Math.abs(angDiffDeg(pts[i][7], row[9])) < 1e-6, 'roll row ' + i);
    assert.ok(Math.abs(pts[i][10] - row[10]) < 1e-6, 'err row ' + i);
  }
  // and the 12 magnetometer coefficients
  for (let c = 0; c < 12; c++) {
    const orig = +coefRows[c + 1][1];
    assert.ok(Math.abs(res.coefs[c] - orig) < 1e-9 * (1 + Math.abs(orig)),
      'coef ' + c + ': ' + res.coefs[c] + ' vs ' + orig);
  }
});

// ---------------- Excel I/O ----------------
ok('XlsIo export/import round-trip', () => {
  const grid = [[]];
  for (let i = 1; i <= 5; i++) {
    grid.push([i, i * 10, -i, 2000 + i, i, 2 * i, -2040, 120, 1.5, 2.5, -0.3]);
  }
  const coefs = Array.from({ length: 24 }, (_, i) => i * 1e-3 - 1.5);
  const blob = XlsIo.exportWorkbook(grid, coefs, 'test.xls');
  return blob.arrayBuffer().then(buf => {
    const back = XlsIo.importWorkbook(new Uint8Array(buf));
    assert.strictEqual(back.values.length, 5);
    assert.strictEqual(+back.values[1][1], 20);
    assert.strictEqual(+back.values[1][7], 120);
    assert.strictEqual(back.coefs.length, 24);
    assert.ok(Math.abs(+back.coefs[23] - coefs[23]) < 1e-9);
  });
});

ok('XlsIo writes coefficients in scientific number format (nfExp,8)', () => {
  const XLSX = global.XLSX;
  const grid = [[]];
  for (let i = 1; i <= 3; i++) grid.push([i, 1, 2, 3, 4, 5, -2040, 0, 1.25, -2.5, 0.3]);
  const coefs = Array.from({ length: 24 }, (_, i) => (i + 1) * 1e-5);
  const blob = XlsIo.exportWorkbook(grid, coefs, 'test2.xls');

  // inspect the BIFF8 records like Excel sees them
  return blob.arrayBuffer().then(buf => {
    const cfb = XLSX.CFB.read(new Uint8Array(buf), { type: 'array' });
    const entry = cfb.FileIndex.find(e => e.content && /^(Workbook|Book)$/.test(e.name));
    const wb = Buffer.from(entry.content);
    const u16 = (p) => wb.readUInt16LE(p);
    let pos = 0, sheet = -1;
    const fmts = {}, xfs = [], cells = [];
    while (pos + 4 <= wb.length) {
      const op = u16(pos), len = u16(pos + 2);
      if (op === 0x041E) {
        const ifmt = u16(pos + 4), cch = u16(pos + 6), flags = wb[pos + 8];
        let s = '';
        for (let i = 0; i < cch; i++) {
          s += String.fromCharCode(flags & 1 ? u16(pos + 9 + i * 2) : wb[pos + 9 + i]);
        }
        fmts[ifmt] = s;
      } else if (op === 0x00E0) {
        xfs.push(u16(pos + 4 + 2)); // ifmt
      } else if (op === 0x0809 && len >= 4 &&
                 (u16(pos + 4) === 0x0010 || u16(pos + 6) === 0x0010)) {
        sheet++;
      } else if (op === 0x0203) {
        cells.push({ sheet, row: u16(pos + 4), col: u16(pos + 6), ixfe: u16(pos + 8) });
      }
      pos += 4 + len;
    }
    // custom formats of the original program
    assert.strictEqual(fmts[165], '0.00000000E+00');
    assert.strictEqual(fmts[164], '0.0');
    // BOUNDSHEET absolute pointers must still resolve to BOF records
    // (insertion of FORMAT/XF records shifts the sheet substreams)
    let bpos = 0;
    while (bpos + 4 <= wb.length) {
      const op = u16(bpos), len = u16(bpos + 2);
      if (op === 0x0085) {
        const lbPlyPos = wb.readUInt32LE(bpos + 4);
        assert.strictEqual(u16(lbPlyPos), 0x0809, 'BOUNDSHEET -> BOF at ' + lbPlyPos);
      }
      bpos += 4 + len;
    }
    // all 24 coefficient cells reference the scientific format
    const coefCells = cells.filter(c => c.sheet === 1 && c.col === 1 && c.row >= 1 && c.row <= 24);
    assert.strictEqual(coefCells.length, 24, 'coef cells: ' + coefCells.length);
    for (const c of coefCells) {
      assert.strictEqual(xfs[c.ixfe], 165, 'row ' + c.row + ' -> ifmt ' + xfs[c.ixfe]);
    }
    // computed columns of the values sheet: Наклон "0.00", Корпус/Ошибка "0.0"
    const incl = cells.filter(c => c.sheet === 0 && c.col === 8);
    assert.ok(incl.length > 0);
    for (const c of incl) assert.strictEqual(xfs[c.ixfe], 2, 'incl row ' + c.row);
    for (const c of cells.filter(c => c.sheet === 0 && (c.col === 9 || c.col === 10))) {
      assert.strictEqual(xfs[c.ixfe], 164, 'roll/err row ' + c.row);
    }
  });
});

ok('XlsIo imports real Lazarus .xls', () => {
  const f = path.join(ROOT, '..', 'incl_gui', 'Incl_Top_1', '2023-08-10-Probnaya nastroika new.xls');
  const wb = XlsIo.importWorkbook(new Uint8Array(fs.readFileSync(f)));
  assert.ok(wb.values.length > 10, 'rows: ' + wb.values.length);
  assert.strictEqual(wb.coefs.length, 24);
});

ok('XlsIo handles empty template .xls', () => {
  const f = path.join(ROOT, '..', 'incl_gui', 'Incl_Top_1', '2020-04-02-.xls');
  const wb = XlsIo.importWorkbook(new Uint8Array(fs.readFileSync(f)));
  assert.strictEqual(wb.values.length, 0); // just the A0 preset - no data
});

async function main() {
  const wasmOk = await Calc.init();
  console.log('calc engine: ' + (Calc.isWasm() ? 'WebAssembly' : 'JS fallback') +
              ' (init ok=' + wasmOk + ')');

  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { failed++; console.log('FAIL  ' + name + ' :: ' + e.message); }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main();

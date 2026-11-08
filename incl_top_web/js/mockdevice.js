// Mock device: emulates the inclinometer (HWT31+RM3100 telemetry) and the
// control unit (screen mode) over a virtual serial port.
//
// Geometry: the magnetometer and the accelerometer share ONE PCB, rigidly
// fixed in the tube body of the borehole instrument.  The tube pose is:
//   a0   - azimuth of the inclination (direction of the borehole deviation
//          from vertical): rotation around the vertical -> turns ONLY the
//          magnetometer field;
//   incl - borehole inclination (tilt of the tube from vertical): turns both;
//   roll - body rotation (поворот корпуса, 0..359) around the tube axis:
//          turns BOTH sensors by the same angle (kr = -roll), gravity gives
//          this angle to the calibration exactly as the firmware does.
//
// Simulated physics: the magnetometer output is the theoretical earth-field
// vector (same model as uCalcIncl.pas) transformed by a known distortion
// matrix + offset + noise, so that the calibration calculation recovers
// meaningful coefficients from collected points.
//
// Command handling follows the firmware (src/code.c): 0xAA cmd d0..d3 cs,
// cs = (0x0F + sum(d0..d3+hdr+cmd)) & 0xFF; response codes go into the
// res/res1/res2 fields of telemetry frames.  The screen-mode commands
// '*$' (zero set) and '*X' (switch to data mode) are also honoured.

(function (global) {
  'use strict';

  var P = global.Protocol;
  var DEG = Math.PI / 180;
  var MAGN_ANGLE = 70.0;

  function MockDevice() {
    // true physical state
    this.a0 = 0;        // table azimuth, deg
    this.incl = 0;      // tilt, deg
    this.roll = 0;      // body roll, deg
    this.autoRotate = true;
    this.noise = 2;     // LSB RMS
    this.mode = 'screen'; // 'screen' | 'data'
    this.rateHz = 10;

    // known sensor distortion: raw = M * theoretical * gain + off + noise
    this.magScale = 8000; // RM3100-like field gain (counts per unit field)
    this.distortion = [
      [1.06, 0.03, -0.02],
      [0.02, 0.97, 0.04],
      [-0.03, 0.01, 1.04]
    ];
    this.offset = [120, -85, 60];

    // calibration coefficients (as stored by write-coef commands)
    this.coef = new Float64Array(24);
    for (var i = 0; i < 24; i++) this.coef[i] = 0;
    this.coef[0] = 1; this.coef[5] = 1; this.coef[10] = 1;
    this.coef[12] = 1; this.coef[17] = 1; this.coef[22] = 1;

    // command response fields (mirrors code_res/res1/res2 of the firmware)
    this.res = 0;
    this.res1 = 0;
    this.res2 = 0;

    this.zeroOffset = 0; // applied after '*$' zero set
    this.onOut = null;   // bytes from device to host
    this._acc = 0;       // frame accumulator
  }

  MockDevice.prototype._emit = function (bytes) {
    if (this.onOut) this.onOut(bytes);
  };

  function gauss() {
    var u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // Theoretical earth field in body frame (same rotation chain as uCalcIncl).
  MockDevice.prototype._theoreticalField = function (a0, incl, kr) {
    var defx = Math.cos(MAGN_ANGLE * DEG);
    var defz = Math.sin(MAGN_ANGLE * DEG);
    var cm = -a0;

    var hx = defx * Math.cos(cm * DEG);
    var hy = -defx * Math.sin(cm * DEG);

    var t = hx * Math.cos(incl * DEG) - defz * Math.sin(incl * DEG);
    var hz = hx * Math.sin(incl * DEG) + defz * Math.cos(incl * DEG);
    hx = t;

    t = hx * Math.cos(kr * DEG) + hy * Math.sin(kr * DEG);
    hy = -hx * Math.sin(kr * DEG) + hy * Math.cos(kr * DEG);
    hx = t;
    return [hx, hy, hz];
  };

  // One telemetry frame from the current physical state.
  // Convention (matches uCalcIncl): tilt magnitude incl >= 0, body angle
  // kr = -roll so that the calibration's "Корпус" column equals the frame
  // roll.  Roll (поворот корпуса) is 0..359, positive only.
  MockDevice.prototype._makeFrame = function () {
    var i;
    // advance state
    if (this.autoRotate) {
      this.a0 = (this.a0 + 0.6) % 360;
      this.incl = 2 + 5 * Math.abs(Math.sin(this.a0 * 2 * DEG));
      this.roll = (this.roll + 0.35) % 360;
    }
    var incl = Math.max(0, this.incl);
    var roll = ((this.roll % 360) + 360) % 360; // 0..359
    var kr = -roll;

    var g = 2048;
    var ax = g * Math.sin(incl * DEG) * Math.cos(kr * DEG);
    var ay = -g * Math.sin(incl * DEG) * Math.sin(kr * DEG);
    var az = -g * Math.cos(incl * DEG);

    var th = this._theoreticalField(this.a0, incl, kr);
    var m = [0, 0, 0];
    for (i = 0; i < 3; i++) {
      m[i] = this.magScale * (
               this.distortion[i][0] * th[0] +
               this.distortion[i][1] * th[1] +
               this.distortion[i][2] * th[2]) +
             this.offset[i];
    }

    var n = this.noise;
    return P.buildFrame({
      magX: Math.round(m[0] + gauss() * n),
      magY: Math.round(m[1] + gauss() * n),
      magZ: Math.round(m[2] + gauss() * n),
      heading: this.a0 + this.zeroOffset,
      incl: incl,
      roll: roll,
      accX: Math.round(ax + gauss() * n * 4),
      accY: Math.round(ay + gauss() * n * 4),
      accZ: Math.round(az + gauss() * n * 4),
      res: this.res,
      res1: this.res1,
      res2: this.res2
    });
  };

  MockDevice.prototype._makeDisplay = function () {
    var l1 = 'a=' + (this.a0 + this.zeroOffset).toFixed(1) +
             ' P=' + this.incl.toFixed(1);
    var l2 = 'R=' + this.roll.toFixed(1) + ' mode=' + this.mode;
    return P.buildDisplayFrame(l1, l2);
  };

  // Called periodically (e.g. every 50 ms) with elapsed ms since last call.
  MockDevice.prototype.tick = function (dtMs) {
    if (!(dtMs > 0)) dtMs = 50;
    this._acc += dtMs / 1000 * this.rateHz;
    while (this._acc >= 1) {
      this._acc -= 1;
      if (this.mode === 'data') {
        this._emit(this._makeFrame());
      } else {
        this._emit(this._makeDisplay());
      }
    }
  };

  // One sample {mag:[x,y,z], acc:[x,y,z]} for a given pose (used by the
  // table auto-fill demo; same model as the live telemetry).
  // Pose: a0 = table azimuth, incl = tilt magnitude (>=0),
  // roll = body rotation (поворот корпуса), 0..359 (negative wraps).
  MockDevice.prototype.samplePoint = function (a0, incl, roll) {
    var i;
    incl = Math.max(0, incl);
    roll = ((roll % 360) + 360) % 360; // 0..359
    var kr = -roll;
    var g = 2048;
    var ax = g * Math.sin(incl * DEG) * Math.cos(kr * DEG);
    var ay = -g * Math.sin(incl * DEG) * Math.sin(kr * DEG);
    var az = -g * Math.cos(incl * DEG);

    var th = this._theoreticalField(a0, incl, kr);
    var m = [0, 0, 0];
    for (i = 0; i < 3; i++) {
      m[i] = this.magScale * (
               this.distortion[i][0] * th[0] +
               this.distortion[i][1] * th[1] +
               this.distortion[i][2] * th[2]) +
             this.offset[i];
    }
    var n = this.noise;
    return {
      mag: [
        Math.round(m[0] + gauss() * n),
        Math.round(m[1] + gauss() * n),
        Math.round(m[2] + gauss() * n)
      ],
      acc: [
        Math.round(ax + gauss() * n * 4),
        Math.round(ay + gauss() * n * 4),
        Math.round(az + gauss() * n * 4)
      ]
    };
  };

  // Host -> device bytes (commands).
  MockDevice.prototype.write = function (bytes) {
    for (var k = 0; k < bytes.length; k += 7) {
      var b = bytes.subarray(k, Math.min(k + 7, bytes.length));
      if (b.length < 7) break;
      this._handleCommand(b);
    }
  };

  MockDevice.prototype._handleCommand = function (b) {
    // screen-mode commands of the control unit
    if (b[0] === 0x2A /* '*' */) {
      if (b[1] === 0x58 /* 'X' */) {
        this.mode = 'data';
      } else if (b[1] === 0x24 /* '$' */) {
        this.zeroOffset = -this.a0; // zero the azimuth
      }
      return;
    }

    if (b[0] !== P.CMD.HDR || P.cmdChecksum(b) !== b[6]) {
      this.res = P.CMD.BAD;
      return;
    }

    var cmd = b[1];
    var w = P.leBytesToWords(b, 2);
    if (cmd >= 100 && cmd <= 123) {
      this.coef[cmd - 100] = P.leBytesToFloat(b, 2);
      this.res = (this.res + 1) & 0xFFFF;
      return;
    }
    switch (cmd) {
      case P.CMD.ECHO:
        this.res = w[0];
        break;
      case P.CMD.APPLY:
        this.res = P.CMD.APPLY;
        break;
      case P.CMD.READ_BUF:
        this.res = P.CMD.READ_BUF;
        break;
      case P.CMD.SAVE:
        this.res = P.CMD.SAVE;
        break;
      case P.CMD.LOAD:
        this.res = P.CMD.LOAD;
        break;
      case P.CMD.READ_COEF: {
        var idx = w[0];
        if (idx < 24) {
          var f32 = new DataView(new ArrayBuffer(4));
          f32.setFloat32(0, this.coef[idx], true);
          this.res = idx + 100;
          this.res1 = f32.getUint16(0, true);
          this.res2 = f32.getUint16(2, true);
        }
        break;
      }
      default:
        this.res = P.CMD.BAD;
    }
  };

  global.MockDevice = MockDevice;
})(typeof window !== 'undefined' ? window : globalThis);

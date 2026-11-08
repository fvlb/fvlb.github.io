// Excel (.xls, BIFF8) import/export via SheetJS.
// Layout mirrors the Lazarus app (fpspreadsheet):
//   sheet 0 "Значения":     №, hx, hy, hz, ax, ay, az, A0, Наклон, Корпус, Ошибка
//   sheet 1 "Коэффициенты": #, Коэффициент  (24 rows)
//
// Number formats mirror the original exports:
//   Коэффициент  - scientific, 8 decimals  (fpspreadsheet nfExp, 8)
//   Наклон       - fixed, 2 decimals       (nfFixed, 2)
//   Корпус/Ошибка- fixed, 1 decimal        (nfFixed, 1)
// SheetJS CE cannot write number formats to BIFF8, so the workbook stream
// is patched after writing (FORMAT + XF records + cell references), see
// patchBiff8Formats() below.
(function (global) {
  'use strict';

  var XLSX = global.XLSX;

  var VALUES_COLS = ['', 'hx', 'hy', 'hz', 'ax', 'ay', 'az', 'A0', 'Наклон', 'Корпус', 'Ошибка'];
  var COEF_COLS = ['#', 'Коэффициент'];

  // ifmt codes - same numbers fpspreadsheet writes (verified against real
  // exports of the original program)
  var FMT_COEF = 165; // custom "0.00000000E+00"
  var FMT_INCL = 2;   // builtin "0.00"
  var FMT_ROLL = 164; // custom "0.0"
  var FMT_ERR = 164;  // custom "0.0"
  var CUSTOM_FORMATS = { 164: '0.0', 165: '0.00000000E+00' };

  // ---------- BIFF8 number-format patching ----------
  function u16(wb, p) {
    return wb[p] | (wb[p + 1] << 8);
  }

  function makeRec(op, payload) {
    var out = new Uint8Array(4 + payload.length);
    out[0] = op & 0xFF;
    out[1] = (op >> 8) & 0xFF;
    out[2] = payload.length & 0xFF;
    out[3] = (payload.length >> 8) & 0xFF;
    out.set(payload, 4);
    return out;
  }

  function makeFormatRec(ifmt, code) {
    // FORMAT (0x041E): ifmt | cch | grbit | chars - UTF-16LE, exactly as
    // fpspreadsheet writes it (compressed strings are ignored by LibreOffice)
    var payload = new Uint8Array(5 + code.length * 2);
    payload[0] = ifmt & 0xFF;
    payload[1] = (ifmt >> 8) & 0xFF;
    payload[2] = code.length & 0xFF;
    payload[3] = (code.length >> 8) & 0xFF;
    payload[4] = 1; // uncompressed (UTF-16) string
    for (var i = 0; i < code.length; i++) {
      payload[5 + i * 2] = code.charCodeAt(i) & 0xFF;
      payload[6 + i * 2] = (code.charCodeAt(i) >> 8) & 0xFF;
    }
    return makeRec(0x041E, payload);
  }

  // XF (0x00E0) cell record, byte layout copied from fpspreadsheet exports
  // (a "cell XF" - style XFs like the SheetJS default are treated as
  // General by LibreOffice regardless of the format index)
  function makeXfRec(ifmt) {
    var payload = new Uint8Array([
      0x00, 0x00,                   // ifnt: font 0
      ifmt & 0xFF, (ifmt >> 8) & 0xFF,
      0x01, 0x00,                   // grbit: cell XF
      0x20, 0x00, 0x00, 0x3F,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00
    ]);
    return makeRec(0x00E0, payload);
  }

  function concatAll(list) {
    var n = 0, i;
    for (i = 0; i < list.length; i++) n += list[i].length;
    var out = new Uint8Array(n), o = 0;
    for (i = 0; i < list.length; i++) { out.set(list[i], o); o += list[i].length; }
    return out;
  }

  // jobs: [{sheet, row, col, ifmt}, ...] - cell -> number format bindings
  function patchBiff8Formats(data, jobs) {
    var src = (data instanceof Uint8Array) ? data : new Uint8Array(data);
    var cfb = XLSX.CFB.read(src, { type: 'array' });
    var entry = null;
    for (var i = 0; i < cfb.FileIndex.length; i++) {
      var e = cfb.FileIndex[i];
      if (e.content && /^(Workbook|Book)$/.test(e.name)) { entry = e; break; }
    }
    if (!entry || !jobs.length) return src;
    // content may come back as Uint8Array or plain Array depending on the
    // input type - normalize
    var wb = (entry.content instanceof Uint8Array)
      ? entry.content : new Uint8Array(entry.content);

    // walk the BIFF record stream
    var firstXf = -1, lastXfEnd = -1, xfCount = 0;
    var sheet = -1;
    var cells = [];
    var ptrPos = []; // absolute stream pointers (BOUNDSHEET, INDEX)
    var existingFmt = {};
    var pos = 0;
    while (pos + 4 <= wb.length) {
      var op = u16(wb, pos), len = u16(wb, pos + 2);
      if (op === 0x00E0) {                                  // XF
        if (firstXf < 0) firstXf = pos;
        lastXfEnd = pos + 4 + len;
        xfCount++;
      } else if (op === 0x041E) {                           // FORMAT
        existingFmt[u16(wb, pos + 4)] = true;
      } else if (op === 0x0809 && len >= 4 &&
                 (u16(wb, pos + 4) === 0x0010 || u16(wb, pos + 6) === 0x0010)) {
        sheet++;                                            // worksheet BOF
      } else if (op === 0x0203) {                           // NUMBER
        cells.push({
          sheet: sheet,
          row: u16(wb, pos + 4),
          col: u16(wb, pos + 6),
          ixfePos: pos + 8
        });
      } else if (op === 0x0085 && len >= 4) {
        ptrPos.push(pos + 4);   // BOUNDSHEET: absolute pos of the sheet BOF
      } else if (op === 0x020B && len >= 12) {
        for (var q = 12; q + 4 <= len; q += 4) {
          ptrPos.push(pos + 4 + q); // INDEX: absolute pos of DBCELL records
        }
      }
      pos += 4 + len;
    }
    if (firstXf < 0) return src;

    // one new XF record per distinct ifmt used; add missing FORMAT records
    var order = [], seen = {};
    jobs.forEach(function (j) {
      if (!seen[j.ifmt]) { seen[j.ifmt] = true; order.push(j.ifmt); }
    });

    var fmtRecs = [], xfRecs = [], ifmtXf = {};
    order.forEach(function (ifmt, k) {
      ifmtXf[ifmt] = xfCount + k;
      if (CUSTOM_FORMATS[ifmt] && !existingFmt[ifmt]) {
        fmtRecs.push(makeFormatRec(ifmt, CUSTOM_FORMATS[ifmt]));
      }
      xfRecs.push(makeXfRec(ifmt));
    });

    // bind the target cells
    var patches = [];
    jobs.forEach(function (j) {
      for (var c = 0; c < cells.length; c++) {
        var cell = cells[c];
        if (cell.sheet === j.sheet && cell.row === j.row && cell.col === j.col) {
          patches.push({ pos: cell.ixfePos, val: ifmtXf[j.ifmt] });
          return;
        }
      }
    });
    if (!patches.length) return src;

    // rebuild the stream: FORMAT records before the first XF, new XF records
    // after the last XF, ixfe values patched in place
    var insFmt = fmtRecs.length ? concatAll(fmtRecs) : null;
    var insXf = xfRecs.length ? concatAll(xfRecs) : null;
    var addLen = (insFmt ? insFmt.length : 0) + (insXf ? insXf.length : 0);
    var out = new Uint8Array(wb.length + addLen);

    var o = 0;
    out.set(wb.subarray(0, firstXf), o); o += firstXf;
    if (insFmt) { out.set(insFmt, o); o += insFmt.length; }
    out.set(wb.subarray(firstXf, lastXfEnd), o); o += lastXfEnd - firstXf;
    if (insXf) { out.set(insXf, o); o += insXf.length; }
    out.set(wb.subarray(lastXfEnd), o);

    // position of an original byte in the rebuilt stream
    function shifted(p) {
      var s = p;
      if (insFmt && p >= firstXf) s += insFmt.length;
      if (insXf && p >= lastXfEnd) s += insXf.length;
      return s;
    }

    // cell references (2-byte XF indexes)
    patches.forEach(function (p) {
      var pp = shifted(p.pos);
      out[pp] = p.val & 0xFF;
      out[pp + 1] = (p.val >> 8) & 0xFF;
    });

    // absolute stream pointers (4 bytes) move by the total insertion size,
    // because everything they point at lives after the inserted records
    ptrPos.forEach(function (p) {
      var pp = shifted(p);
      var v = ((wb[p] | (wb[p + 1] << 8) | (wb[p + 2] << 16) |
               (wb[p + 3] << 24)) >>> 0) + addLen;
      v = v >>> 0;
      out[pp] = v & 0xFF;
      out[pp + 1] = (v >>> 8) & 0xFF;
      out[pp + 2] = (v >>> 16) & 0xFF;
      out[pp + 3] = (v >>> 24) & 0xFF;
    });

    entry.content = out;
    entry.size = out.length; // CFB.write truncates content to entry.size
    var written = XLSX.CFB.write(cfb, { type: 'array' });
    return (written instanceof Uint8Array) ? written : new Uint8Array(written);
  }

  // ---------- workbook export ----------
  // grid: array of rows; row 0 = header, rows 1..N = values
  // coefs: array of 24 numbers
  function exportWorkbook(grid, coefs, fileName) {
    var wb = XLSX.utils.book_new();
    var i, j, k;

    var ws1 = XLSX.utils.aoa_to_sheet([VALUES_COLS.slice()]);
    for (i = 1; i < grid.length; i++) {
      var row = [];
      for (j = 0; j < 11; j++) {
        var v = grid[i][j];
        if (v === '' || v === undefined || v === null) row.push(null);
        else if (typeof v === 'number') row.push(v);
        else {
          var n = parseFloat(String(v).replace(',', '.'));
          row.push(isFinite(n) ? n : null);
        }
      }
      XLSX.utils.sheet_add_aoa(ws1, [row], { origin: { r: i, c: 0 } });
    }
    ws1['!cols'] = [{ wch: 5 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 },
                    { wch: 10 }, { wch: 10 }, { wch: 8 }, { wch: 12 }, { wch: 12 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, ws1, 'Значения');

    var aoa = [COEF_COLS.slice()];
    for (k = 0; k < 24; k++) aoa.push([k + 1, coefs[k]]);
    var ws2 = XLSX.utils.aoa_to_sheet(aoa);
    ws2['!cols'] = [{ wch: 5 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, ws2, 'Коэффициенты');

    var out = XLSX.write(wb, { bookType: 'xls', bookSST: true, type: 'array' });

    // number formats (scientific for coefficients, fixed for computed cols)
    var jobs = [];
    for (i = 1; i < grid.length; i++) {
      jobs.push({ sheet: 0, row: i, col: 8, ifmt: FMT_INCL });
      jobs.push({ sheet: 0, row: i, col: 9, ifmt: FMT_ROLL });
      jobs.push({ sheet: 0, row: i, col: 10, ifmt: FMT_ERR });
    }
    for (k = 1; k <= 24; k++) {
      jobs.push({ sheet: 1, row: k, col: 1, ifmt: FMT_COEF });
    }
    out = patchBiff8Formats(out, jobs);

    var blob = new Blob([out], { type: 'application/vnd.ms-excel' });
    if (typeof document !== 'undefined') saveBlob(blob, fileName);
    return blob;
  }

  // returns {values: grid rows (1..N as arrays of 11), coefs: [24 numbers]}
  function importWorkbook(data) {
    var wb = XLSX.read(data, { type: 'array' });
    var res = { values: [], coefs: [] };

    if (wb.SheetNames.length > 0) {
      var rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
      for (var i = 1; i < rows.length; i++) {
        var r = rows[i] || [];
        // stop at the first row without hx (same as the original: ReadAsText<>'' )
        if (r[1] === undefined || r[1] === null || r[1] === '') continue;
        var row = [];
        for (var j = 0; j < 11; j++) {
          var v = r[j];
          row.push(v === undefined || v === null || v === '' ? '' : v);
        }
        res.values.push(row);
      }
    }
    if (wb.SheetNames.length > 1) {
      var crows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[1]], { header: 1, raw: true });
      for (var c = 1; c <= 24 && c < crows.length; c++) {
        var cv = crows[c] ? crows[c][1] : '';
        res.coefs.push(cv === undefined || cv === null || cv === '' ? '' : cv);
      }
    }
    return res;
  }

  function saveBlob(blob, fileName) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
  }

  global.XlsIo = {
    exportWorkbook: exportWorkbook,
    importWorkbook: importWorkbook,
    saveBlob: saveBlob,
    _patchBiff8Formats: patchBiff8Formats // exposed for tests
  };
})(typeof window !== 'undefined' ? window : globalThis);

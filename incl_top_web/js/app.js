// UI wiring: port of uMain.pas to the browser.
(function () {
  'use strict';

  var P = window.Protocol;
  var C = window.Colors;
  var $ = function (id) { return document.getElementById(id); };

  // ---------- state ----------
  var AVG_SIZE = 0;
  var kx = new Averager(), ky = new Averager(), kz = new Averager();
  var ax = new Averager(), ay = new Averager(), az = new Averager();
  var heading = new Averager();
  var incl = 0, roll = 0;
  var testCode = 0, testCode1 = 0, testCode2 = 0;

  var isConnected = false;
  var transport = null;
  var parser = null;
  var mockDevice = new MockDevice(); // one shared virtual device
  var bleDevice = null;              // remembered BluetoothDevice (for reconnect)
  var connectPending = false;
  var closePending = Promise.resolve();
  var lastConnectAttempt = 0;

  var rcvCnt = 0;            // 100 ms ticks since last frame
  var rcvCntPerSecond = 0;
  var rcvCntRcnct = 50;      // ticks (5 s) -> reconnect
  var connectTime = 0;

  var tableRow = 1;
  var selectedRow = 1;
  var exportBtn = 0;
  var iSendCoef = 0;
  var logFileBuffer = '';
  var logStrCnt = 0;

  var GRID_ROWS = 66;
  var A0_PRESET = [];        // A0 column preset (same as prepareTable)

  (function buildA0Preset() {
    var i;
    for (i = 1; i <= 66; i++) A0_PRESET[i] = 0;
    for (i = 1; i <= 6; i++) {
      A0_PRESET[i] = 0;
      A0_PRESET[i + 6] = 120;
      A0_PRESET[i + 12] = 240;
    }
    for (i = 1; i <= 4; i++) {
      A0_PRESET[i + 18] = 240;
      A0_PRESET[i + 38] = 240;
      A0_PRESET[i + 42] = 240;
      A0_PRESET[i + 62] = 240;
      A0_PRESET[i + 22] = 120;
      A0_PRESET[i + 34] = 120;
      A0_PRESET[i + 46] = 120;
      A0_PRESET[i + 58] = 120;
      A0_PRESET[i + 26] = 0;
      A0_PRESET[i + 30] = 0;
      A0_PRESET[i + 50] = 0;
      A0_PRESET[i + 54] = 0;
    }
  })();

  // ---------- settings ----------
  var settings = {};
  function loadSettings() {
    try { settings = JSON.parse(localStorage.getItem('inclweb') || '{}'); }
    catch (e) { settings = {}; }
  }
  function saveSettings() {
    settings.baud = $('baudSel').value;
    settings.reconnect = $('chkReconnect').checked;
    settings.avg = $('chkAvg').checked;
    settings.inclAngle = $('chkInclAngle').checked;
    settings.writeLog = $('chkLogFile').checked;
    settings.wake = $('chkWake').checked;
    localStorage.setItem('inclweb', JSON.stringify(settings));
  }

  // ---------- wake lock (keep the phone screen on during field work) ----------
  var wakeLock = null;
  function updateWakeLock() {
    if (!('wakeLock' in navigator)) return;
    if ($('chkWake').checked && document.visibilityState === 'visible') {
      if (wakeLock) return;
      navigator.wakeLock.request('screen').then(function (wl) {
        wakeLock = wl;
        wl.addEventListener('release', function () { wakeLock = null; });
      }).catch(function () { /* denied or unsupported */ });
    } else if (wakeLock) {
      wakeLock.release();
      wakeLock = null;
    }
  }

  // ---------- logging ----------
  function logAdd(msg, isErr) {
    var tb = $('logGrid').tBodies[0];
    var tr = document.createElement('tr');
    if (isErr) tr.className = 'err';
    var t = new Date().toTimeString().slice(0, 8);
    tr.innerHTML = '<td>' + t + '</td><td></td>';
    tr.lastChild.textContent = msg;
    tb.appendChild(tr);
    while (tb.children.length > 500) tb.removeChild(tb.firstChild);
    $('logGrid').parentNode.scrollTop = 1e9;

    if ($('chkLogFile').checked) {
      logFileBuffer += t + '\t' + msg + '\n';
    }
    logStrCnt++;
  }

  function hexOf(u8) {
    return Array.prototype.map.call(u8, function (b) {
      return b.toString(16).toUpperCase().padStart(2, '0');
    }).join(' ');
  }

  // ---------- protocol callbacks ----------
  function onFrame(f) {
    kx.addValue(f.magX); ky.addValue(f.magY); kz.addValue(f.magZ);
    heading.addValue(f.heading);
    incl = f.incl;
    // поворот корпуса: 0..359 (положительный), старая прошивка шлёт знаковый
    roll = f.roll < 0 ? f.roll + 360 : f.roll;
    ax.addValue(f.accX); ay.addValue(f.accY); az.addValue(f.accZ);
    testCode = f.res; testCode1 = f.res1; testCode2 = f.res2;

    if ($('chkLogRx').checked) {
      logAdd(
        [f.magX, f.magY, f.magZ, f.accX, f.accY, f.accZ].map(function (v) {
          return String(Math.round(v)).padStart(9);
        }).join('\t') + '\t' +
        [f.heading, f.incl, f.roll].map(function (v) {
          return v.toFixed(v === f.incl ? 2 : 1).padStart(7);
        }).join('\t'));
    }
    rcvCnt = 0;
    rcvCntPerSecond++;
  }

  function onDisplay(l1, l2) {
    $('disp1').textContent = l1;
    $('disp2').textContent = l2;
    // the device is alive: keep the reconnect watchdog quiet
    // (same as the Pascal original: rcvCnt := 0 after '%%' frames)
    rcvCnt = 0;
  }

  function onBadCrc(bytes) {
    if ($('chkBadCrc').checked) {
      logAdd('bad crc ' + hexOf(bytes), true);
    }
  }

  // ---------- grids ----------
  function prepareTable() {
    var g = $('gridValues');
    g.innerHTML = '';
    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    ['', 'hx', 'hy', 'hz', 'ax', 'ay', 'az', 'A0', 'Наклон', 'Корпус', 'Ошибка']
      .forEach(function (h) {
        var th = document.createElement('th');
        th.textContent = h;
        hr.appendChild(th);
      });
    thead.appendChild(hr);
    g.appendChild(thead);

    var tb = document.createElement('tbody');
    for (var i = 1; i <= GRID_ROWS; i++) {
      var tr = document.createElement('tr');
      tr.dataset.row = i;
      for (var j = 0; j < 11; j++) {
        var td = document.createElement('td');
        if (j === 0) {
          td.textContent = i;
        } else if (j === 7) {
          td.textContent = A0_PRESET[i];
          td.style.background = C.gradientColor240(A0_PRESET[i]);
        } else if (j <= 6) {
          td.className = 'num';
          td.contentEditable = 'true';
          var band = (i <= 18) || (i >= 31 && i <= 42) || (i >= 55)
            ? 'rgb(250,200,170)' : 'rgb(255,230,150)';
          td.style.background = band;
        }
        tr.appendChild(td);
      }
      tr.addEventListener('mousedown', function () {
        selectedRow = +this.dataset.row;
      });
      tb.appendChild(tr);
    }
    g.appendChild(tb);
    tableRow = 1;

    var gc = $('gridCoefs');
    gc.innerHTML = '';
    var th2 = document.createElement('thead');
    var hr2 = document.createElement('tr');
    ['#', 'Коэффициент'].forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      hr2.appendChild(th);
    });
    th2.appendChild(hr2);
    gc.appendChild(th2);
    var tb2 = document.createElement('tbody');
    for (var k = 1; k <= 24; k++) {
      var tr2 = document.createElement('tr');
      tr2.innerHTML = '<td>' + k + '</td><td class="mono"></td>';
      tb2.appendChild(tr2);
    }
    gc.appendChild(tb2);
  }

  function gridRows() {
    // rows as [hx..A0] arrays; stop at first empty hx (like ReadAsText<>'')
    var out = [];
    var trs = $('gridValues').tBodies[0].rows;
    for (var i = 0; i < trs.length; i++) {
      var cells = trs[i].children;
      var hx = cells[1].textContent.trim();
      if (hx === '') continue;
      var row = [];
      for (var j = 1; j <= 7; j++) {
        row.push(parseFloat(cells[j].textContent.replace(',', '.')) || 0);
      }
      row.push(i); // source row index for writing results back
      out.push(row);
    }
    return out;
  }

  // ---------- calculation ----------
  function recalc() {
    var rows = gridRows();
    if (rows.length < 2) return;

    var points = rows.map(function (r) {
      return [r[0], r[1], r[2], r[3], r[4], r[5], r[6], 0, 0, 0, 0];
    });
    var res = Calc.run(points, $('chkInclAngle').checked);

    var st = $('lblStatusCoef');
    if (res.res === 1) {
      st.textContent = 'Ok';
      st.className = 'status ok';
    } else {
      st.textContent = 'Ошибка';
      st.className = 'status err';
    }

    var trs = $('gridValues').tBodies[0].rows;
    for (var i = 0; i < rows.length; i++) {
      var tr = trs[rows[i][7]];
      var p = points[i];
      tr.children[8].textContent = p[8].toFixed(2);
      tr.children[9].textContent = p[7].toFixed(1);
      tr.children[10].textContent = p[10].toFixed(1);
      tr.children[10].style.background = C.gradientColor04(Math.abs(p[10]));
      tr.children[8].style.background = C.gradientColor90(p[8]);
    }

    var crs = $('gridCoefs').tBodies[0].rows;
    for (var c = 0; c < 24; c++) {
      crs[c].children[1].textContent = res.coefs[c].toExponential(8);
    }
  }

  // ---------- table recording ----------
  function stepBack() {
    if (tableRow > 1) tableRow--;
    exportBtn = 3;
    markCurrentRow();
    if (navigator.vibrate) navigator.vibrate(15);
  }

  function setPos() {
    tableRow = selectedRow;
    markCurrentRow();
  }

  function recordPoint() {
    var trs = $('gridValues').tBodies[0].rows;
    if (tableRow < 1) tableRow = 1;
    if (tableRow > trs.length) {
      // grow like the original grid (up to Calc.MAX_POINTS)
      if (trs.length >= Calc.MAX_POINTS) return;
      var tb = $('gridValues').tBodies[0];
      var tr = document.createElement('tr');
      tr.dataset.row = tableRow;
      for (var j = 0; j < 11; j++) {
        var td = document.createElement('td');
        if (j === 0) td.textContent = tableRow;
        else if (j <= 6) { td.className = 'num'; td.contentEditable = 'true'; }
        tr.appendChild(td);
      }
      tr.addEventListener('mousedown', function () { selectedRow = +this.dataset.row; });
      tb.appendChild(tr);
    }
    var cells = trs[tableRow - 1].children;
    cells[1].textContent = kx.getAvgInt();
    cells[2].textContent = ky.getAvgInt();
    cells[3].textContent = kz.getAvgInt();
    cells[4].textContent = ax.getAvgInt();
    cells[5].textContent = ay.getAvgInt();
    cells[6].textContent = az.getAvgInt();

    tableRow++;
    exportBtn = 10;
    recalc();
    markCurrentRow();
    if (navigator.vibrate) navigator.vibrate(30); // touch feedback (mobile)
  }

  function markCurrentRow() {
    var trs = $('gridValues').tBodies[0].rows;
    for (var i = 0; i < trs.length; i++) {
      trs[i].classList.toggle('rowcur', i === tableRow - 1);
    }
    if (trs[tableRow - 1]) {
      trs[tableRow - 1].scrollIntoView({ block: 'nearest' });
    }
  }

  // ---------- serial ----------
  function frameToBytes(bytes) {
    parser.feed(bytes);
    $('lblCmd').textContent = parser.hexTail(32);
  }

  function buildPortList() {
    var sel = $('portSel');
    sel.innerHTML = '';
    var o = document.createElement('option');
    o.value = 'mock';
    o.textContent = 'Виртуальный порт (мок-устройство)';
    sel.appendChild(o);
    if (Transports.bleSupported()) {
      var bo = document.createElement('option');
      bo.value = 'ble';
      bo.textContent = bleDevice
        ? 'BLE: ' + (bleDevice.name || 'Nordic UART')
        : 'Выбрать BLE-устройство... (Nordic UART)';
      sel.appendChild(bo);
    }
    if (Transports.webSerialSupported()) {
      navigator.serial.getPorts().then(function (ports) {
        ports.forEach(function (p, i) {
          var opt = document.createElement('option');
          opt.value = 'serial' + i;
          var info = p.getInfo ? p.getInfo() : {};
          opt.textContent = 'Serial 0x' + ((info.usbVendorId || 0) >>> 0).toString(16) +
            ':0x' + ((info.usbProductId || 0) >>> 0).toString(16);
          sel.appendChild(opt);
        });
        var opt = document.createElement('option');
        opt.value = 'new';
        opt.textContent = 'Выбрать порт... (Web Serial)';
        sel.appendChild(opt);
      });
    } else {
      var opt = document.createElement('option');
      opt.value = 'na';
      opt.textContent = 'Web Serial недоступен (нужен Chrome/Edge)';
      opt.disabled = true;
      sel.appendChild(opt);
    }
  }

  function connect() {
    if (isConnected) return;
    if (connectPending) {
      logAdd('Запрос порта уже выполняется — дождитесь или закройте окно выбора Chrome', true);
      return;
    }
    var sel = $('portSel').value;
    var baud = parseInt($('baudSel').value, 10) || 38400;
    var portPromise;

    connectPending = true;
    lastConnectAttempt = Date.now();

    if (sel === 'mock') {
      transport = new Transports.MockPort(mockDevice);
      portPromise = Promise.resolve();
    } else if (sel === 'new') {
      // requestPort() requires a user gesture - never auto-retried
      logAdd('Открывается окно выбора порта Chrome — оно может быть ПОД главным окном (Alt-Tab)');
      $('btnConnect').textContent = 'Выбор порта...';
      portPromise = Transports.requestWebSerialPort().then(function (p) {
        transport = new Transports.WebSerialPort(p);
        buildPortList();
      });
    } else if (sel.indexOf('serial') === 0) {
      var idx = +sel.slice(6);
      portPromise = navigator.serial.getPorts().then(function (ports) {
        if (!ports[idx]) throw new Error('порт недоступен');
        transport = new Transports.WebSerialPort(ports[idx]);
      });
    } else if (sel === 'ble') {
      // requestDevice() needs a user gesture; after the first pairing the
      // device is remembered and gatt.connect() works without a gesture
      // (so auto-reconnect is possible)
      portPromise = (bleDevice ? Promise.resolve(bleDevice) : Transports.requestBleDevice())
        .then(function (d) {
          bleDevice = d;
          transport = new Transports.BlePort(d);
          transport.onDisconnected = function () {
            logAdd('BLE: связь потеряна', true);
            isConnected = false;
            $('btnConnect').textContent = 'Подключить';
            $('portSel').disabled = false;
            $('baudSel').disabled = false;
          };
          buildPortList();
        });
    } else {
      connectPending = false;
      return;
    }

    portPromise
      .then(function () {
        return closePending; // never reopen before the previous close settles
      })
      .then(function () {
        parser.reset();
        transport.onBytes = frameToBytes;
        return transport.open(baud);
      })
      .then(function () {
        connectPending = false;
        isConnected = true;
        rcvCnt = 0; // like the Pascal original
        $('btnConnect').textContent = 'Отключить';
        $('portSel').disabled = true;
        $('baudSel').disabled = true;
        logAdd('Подключено к ' + transport.info());
      })
      .catch(function (e) {
        connectPending = false;
        transport = null;
        $('btnConnect').textContent = 'Подключить';
        logAdd('Ошибка подключения: ' + (e && e.message ? e.message : e), true);
      });
  }

  function disconnect() {
    isConnected = false;
    if (transport) closePending = transport.close();
    transport = null;
    $('btnConnect').textContent = 'Подключить';
    $('portSel').disabled = false;
    $('baudSel').disabled = false;
    logAdd('Отключено');
  }

  // ---------- commands ----------
  function sendCmd(cmdType, cmdAddr, f) {
    if (!isConnected || !transport) return;
    var b = P.buildCommand(cmdType, cmdAddr, P.floatToLeBytes(f));
    transport.write(b);
    logAdd('TX ' + hexOf(b));
  }

  function sendCmd2(cmdType, cmdAddr, w1, w2) {
    if (!isConnected || !transport) return;
    var b = P.buildCommand(cmdType, cmdAddr, P.wordsToLeBytes(w1, w2));
    transport.write(b);
    logAdd('TX ' + hexOf(b));
  }

  function currentCoefValue(k) { // k = 0..23
    var cell = $('gridCoefs').tBodies[0].rows[k].children[1];
    var v = parseFloat(cell.textContent);
    return isFinite(v) ? v : 0;
  }

  // ---------- font autoscale (setMaxFont) ----------
  var canvas = document.createElement('canvas');
  var ctx = null;
  try { ctx = canvas.getContext ? canvas.getContext('2d') : null; } catch (e) { /* jsdom */ }
  function fitText(el) {
    if (!ctx) return;
    var w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    var size = parseFloat(getComputedStyle(el).fontSize);
    var base = size;
    ctx.font = getComputedStyle(el).font;
    var tw = ctx.measureText(el.textContent).width;
    if (tw <= 0) return;
    var t = Math.min(w / tw, h / (base * 1.2));
    if (Math.abs(t - 1) > 0.05) {
      el.style.fontSize = Math.max(12, Math.round(base * t)) + 'px';
    }
  }

  // ---------- timers ----------
  function timer100ms() {
    rcvCnt++;

    var ledColors = ['#00dd00', '#ffff00', '#ffff00', '#ff0000'];
    $('rxLed').style.background = ledColors[Math.min(3, Math.floor(4 * rcvCnt / rcvCntRcnct))];

    if ($('chkReconnect').checked) {
      if (rcvCnt > rcvCntRcnct && isConnected) {
        disconnect();
        logAdd('disconnect (нет данных)');
      }
      // cooldown + only transports that can reopen without a user gesture
      // (Web Serial requestPort / first BLE pairing reject outside a click)
      var selNow = $('portSel').value;
      var canAuto = selNow === 'mock' || selNow.indexOf('serial') === 0 ||
                    (selNow === 'ble' && !!bleDevice);
      if (rcvCnt > rcvCntRcnct + 5 && !isConnected && !connectPending &&
          Date.now() - lastConnectAttempt > 5000 && canAuto) {
        connect();
        logAdd('connect');
      }
    }

    $('lblExportFlash').style.visibility =
      (exportBtn > 0 && exportBtn % 2 === 1) ? 'visible' : 'hidden';
    if (exportBtn > 0) exportBtn--;

    AVG_SIZE = $('chkAvg').checked ? 20 : 0;
    [kx, ky, kz, ax, ay, az, heading].forEach(function (a) { a.size = AVG_SIZE; });

    // keep the mock panel in sync with the device (e.g. after «Режим передачи»)
    if ($('mockMode').value !== mockDevice.mode) $('mockMode').value = mockDevice.mode;

    $('lvMagX').textContent = kx.getAvgString();
    $('lvMagY').textContent = ky.getAvgString();
    $('lvMagZ').textContent = kz.getAvgString();
    $('lvAccX').textContent = ax.getAvgString();
    $('lvAccY').textContent = ay.getAvgString();
    $('lvAccZ').textContent = az.getAvgString();

    $('lblRes').textContent = testCode;
    $('lblField1').textContent = testCode1;
    $('lblField2').textContent = testCode2;

    var aClr = ['#99ff99', '#ffff99', '#ffcc66', '#ff6666'];
    $('devC').style.background =
      aClr[Math.min(Math.floor(Math.max(kx.delta, ky.delta, kz.delta) / 5), 3)];
    $('devA').style.background =
      aClr[Math.min(Math.floor(Math.max(ax.delta, ay.delta, az.delta) / 5), 3)];

    $('lvRoll').textContent = roll.toFixed(1);
    $('lvPitch').textContent = incl.toFixed(2);
    $('lvAz').textContent = heading.avg.toFixed(1);

    $('devCTxt').textContent = ' ' + [kx.delta, ky.delta, kz.delta].map(function (d) {
      return Math.round(d).toString().padStart(3);
    }).join('  ') + ' ';
    $('devATxt').textContent = ' ' + [ax.delta, ay.delta, az.delta].map(function (d) {
      return Math.round(d).toString().padStart(3);
    }).join('  ') + ' ';

    ['lvMagX', 'lvMagY', 'lvMagZ', 'lvAccX', 'lvAccY', 'lvAccZ',
     'lvRoll', 'lvPitch', 'lvAz', 'devCTxt', 'devATxt', 'disp1', 'disp2']
      .forEach(function (id) { fitText($(id)); });

    $('progCoef').style.width = iSendCoef > 0 ? (iSendCoef - 100) / 24 * 100 + '%' : '0';
  }

  function timer1s() {
    $('lblRx').textContent = Math.min(rcvCntPerSecond, 99);
    rcvCntPerSecond = 0;
    connectTime++;
  }

  // coefficient send queue (one coef per 150 ms)
  function timerSendCoef() {
    if (iSendCoef <= 0) return;
    var k = iSendCoef - 100;
    var t = currentCoefValue(k);
    $('lblSendCoef').textContent = t.toExponential(8);
    sendCmd(P.CMD.HDR, iSendCoef, t);
    iSendCoef++;
    if (iSendCoef > 100 + 23) iSendCoef = 0;
  }

  // ---------- Excel ----------
  function readFileAsArrayBuffer(file) {
    if (file.arrayBuffer) return file.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error); };
      fr.readAsArrayBuffer(file);
    });
  }

  function exportExcel() {
    var name = new Date().toISOString().slice(0, 10) + '-';
    name = window.prompt('Сохранение настроек\nВведите имя файла :', name);
    if (!name) { window.alert('Указано неверное имя файла!'); return; }

    var grid = [[]];
    var trs = $('gridValues').tBodies[0].rows;
    for (var i = 0; i < trs.length; i++) {
      var row = [];
      for (var j = 0; j < 11; j++) {
        var txt = trs[i].children[j].textContent.trim();
        row.push(txt === '' ? '' : txt);
      }
      grid.push(row);
    }
    var coefs = [];
    var crs = $('gridCoefs').tBodies[0].rows;
    for (var c = 0; c < 24; c++) coefs.push(currentCoefValue(c));
    XlsIo.exportWorkbook(grid, coefs, name + '.xls');
    logAdd('Экспорт в ' + name + '.xls');
  }

  function importExcel(file) {
    readFileAsArrayBuffer(file).then(function (buf) {
      var data = XlsIo.importWorkbook(new Uint8Array(buf));
      prepareTable();
      var trs = $('gridValues').tBodies[0].rows;
      for (var i = 0; i < data.values.length && i < trs.length; i++) {
        var v = data.values[i];
        for (var j = 1; j <= 7; j++) {
          trs[i].children[j].textContent = (v[j] === '' || v[j] === undefined) ? '' : v[j];
        }
        if (v[7] !== '' && v[7] !== undefined) {
          trs[i].children[7].style.background = C.gradientColor240(+v[7]);
        }
      }
      tableRow = Math.min(data.values.length + 1, trs.length);
      var crs = $('gridCoefs').tBodies[0].rows;
      for (var c = 0; c < 24; c++) {
        crs[c].children[1].textContent =
          (data.coefs[c] === '' || data.coefs[c] === undefined)
            ? '' : (+data.coefs[c]).toExponential(8);
      }
      recalc();
      markCurrentRow();
      logAdd('Импорт из ' + file.name + ' (' + data.values.length + ' строк)');
    }).catch(function (e) {
      logAdd('Ошибка импорта: ' + e.message, true);
    });
  }

  // ---------- mock auto-fill ----------
  function autoFillTable() {
    var dev = mockDevice;
    var trs = $('gridValues').tBodies[0].rows;
    for (var i = 0; i < trs.length; i++) {
      var a0 = parseFloat(trs[i].children[7].textContent) || 0;
      var inclP = 2 + 10 * Math.abs(Math.sin(0.7 * (i + 1)));
      var rollP = (i * 147) % 360; // поворот корпуса: 0..359
      var s = dev.samplePoint(a0, inclP, rollP);
      trs[i].children[1].textContent = s.mag[0];
      trs[i].children[2].textContent = s.mag[1];
      trs[i].children[3].textContent = s.mag[2];
      trs[i].children[4].textContent = s.acc[0];
      trs[i].children[5].textContent = s.acc[1];
      trs[i].children[6].textContent = s.acc[2];
    }
    tableRow = trs.length + 1;
    recalc();
    markCurrentRow();
    logAdd('Таблица заполнена измерениями мок-устройства');
  }

  // ---------- tabs ----------
  function wireTabs(tabsId) {
    var tabs = $(tabsId).children;
    Array.prototype.forEach.call(tabs, function (tab) {
      tab.addEventListener('click', function () {
        Array.prototype.forEach.call(tabs, function (t) { t.classList.remove('active'); });
        tab.classList.add('active');
        var pages = $(tabsId).parentNode.querySelectorAll('.tabpage');
        Array.prototype.forEach.call(pages, function (p) {
          p.classList.toggle('active', p.id === tab.dataset.tab);
        });
      });
    });
  }

  // ---------- init ----------
  var inited = false;
  function init() {
    if (inited) return;
    inited = true;
    loadSettings();
    prepareTable();

    parser = new P.StreamParser(onFrame, onDisplay, onBadCrc);

    // capability diagnostics (for remote troubleshooting)
    logAdd('Диагностика: secureContext=' + !!window.isSecureContext +
      ', Web Serial=' + (Transports.webSerialSupported() ? 'да' : 'нет') +
      ', BLE=' + (Transports.bleSupported() ? 'да' : 'нет') +
      ', WebAssembly=' + (typeof WebAssembly !== 'undefined' ? 'да' : 'нет'));

    Calc.init().then(function (ok) {
      // status goes to the log, not the header
      logAdd(ok ? 'Расчёт: WebAssembly' : 'Расчёт: JS fallback (WASM недоступен)', !ok);
    });

    buildPortList();
    if (settings.baud) $('baudSel').value = settings.baud;
    $('chkReconnect').checked = settings.reconnect !== false;
    $('chkAvg').checked = !!settings.avg;
    $('chkInclAngle').checked = !!settings.inclAngle;
    $('chkLogFile').checked = !!settings.writeLog;
    $('chkWake').checked = settings.wake !== false;

    wireTabs('tabsLeft');
    wireTabs('tabsTable');

    // buttons
    $('btnConnect').addEventListener('click', function () {
      if (isConnected) disconnect(); else connect();
    });
    $('btnRecord').addEventListener('click', recordPoint);
    $('btnStepBack').addEventListener('click', stepBack);
    $('btnSetPos').addEventListener('click', setPos);
    // mobile action bar (same actions, big touch buttons)
    $('btnRecordM').addEventListener('click', recordPoint);
    $('btnStepBackM').addEventListener('click', stepBack);
    $('btnSetPosM').addEventListener('click', setPos);
    $('btnZero').addEventListener('click', function () {
      sendCmd(Ord('*'), Ord('$'), 0);
    });
    $('btnDataMode').addEventListener('click', function () {
      sendCmd(Ord('*'), Ord('X'), 0);
    });
    $('btnHelp').addEventListener('click', function () {
      window.open('help.pdf', '_blank');
    });
    $('btnClearLog').addEventListener('click', function () {
      $('logGrid').tBodies[0].innerHTML = '';
      parser.reset();
      $('lblCmd').textContent = '';
      kx.clear(); ky.clear(); kz.clear();
      ax.clear(); ay.clear(); az.clear();
      heading.clear();
    });
    $('btnDownloadLog').addEventListener('click', function () {
      XlsIo.saveBlob(new Blob([logFileBuffer], { type: 'text/plain' }), 'out.txt');
    });

    $('btnClearTable').addEventListener('click', function () { prepareTable(); });
    $('btnRecalc').addEventListener('click', recalc);
    $('btnExportXls').addEventListener('click', exportExcel);
    $('btnImportXls').addEventListener('click', function () { $('fileXls').click(); });
    $('fileXls').addEventListener('change', function () {
      if (this.files && this.files[0]) importExcel(this.files[0]);
      this.value = '';
    });

    $('btnEcho').addEventListener('click', function () {
      sendCmd2(P.CMD.HDR, P.CMD.ECHO, parseInt($('spinEcho').value, 10) || 0, 5678);
    });
    $('btnSendCoef').addEventListener('click', function () {
      if (!isConnected) { logAdd('Не подключено', true); return; }
      iSendCoef = 100;
      // switch to the coefficient tab like the original
      document.querySelector('#tabsTable .tab[data-tab="tabCoefs"]').click();
    });
    $('btnApplyCoef').addEventListener('click', function () {
      sendCmd2(P.CMD.HDR, P.CMD.APPLY, 0, 0);
    });
    $('btnSaveCoef').addEventListener('click', function () {
      sendCmd2(P.CMD.HDR, P.CMD.SAVE, 0, 0);
    });

    // settings persistence
    ['baudSel', 'chkReconnect', 'chkAvg', 'chkInclAngle', 'chkLogFile'].forEach(function (id) {
      $(id).addEventListener('change', saveSettings);
    });
    $('chkWake').addEventListener('change', function () {
      saveSettings();
      updateWakeLock();
    });
    document.addEventListener('visibilitychange', updateWakeLock);
    updateWakeLock();

    // hotkeys: Esc = записать, ~ = шаг назад
    document.addEventListener('keyup', function (e) {
      if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.key === 'Escape') { recordPoint(); e.preventDefault(); }
      if (e.key === '`' || e.key === '~' || e.code === 'Backquote') {
        stepBack();
        e.preventDefault();
      }
    });

    // mock panel
    $('mockToggle').addEventListener('click', function () {
      var body = $('mockBody');
      body.classList.toggle('open');
      this.textContent = (body.classList.contains('open') ? '▾' : '▸') +
        ' Мок-устройство (симулятор прибора)';
    });
    $('mockMode').addEventListener('change', function () {
      mock().mode = this.value;
    });
    $('mockAuto').addEventListener('change', function () {
      mock().autoRotate = this.checked;
    });
    $('mockNoise').addEventListener('input', function () {
      mock().noise = +this.value;
      $('mockNoiseVal').textContent = this.value;
    });
    ['A0', 'Incl', 'Roll'].forEach(function (name) {
      $('mock' + name).addEventListener('input', function () {
        mock().autoRotate = false;
        $('mockAuto').checked = false;
        var prop = name === 'A0' ? 'a0' : (name === 'Incl' ? 'incl' : 'roll');
        mock()[prop] = +this.value;
        $('mock' + name + 'Val').textContent = this.value;
      });
    });
    $('btnAutoFill').addEventListener('click', autoFillTable);

    // offline support (PWA): works without network in the field
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }

    function mock() {
      return mockDevice;
    }

    setInterval(timer100ms, 100);
    setInterval(timer1s, 1000);
    setInterval(timerSendCoef, 150);
  }

  function Ord(c) { return c.charCodeAt(0); }

  document.addEventListener('DOMContentLoaded', init);
})();

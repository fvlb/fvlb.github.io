// UI end-to-end test: loads the real index.html + scripts in jsdom,
// connects the mock device through the UI and exercises the workflow.
// Run: node tests/test_ui.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');

const vc = new VirtualConsole();
vc.on('jsdomError', () => {}); // silence "not implemented" (prompt/alert/canvas)
vc.on('error', () => {});

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const dom = new JSDOM(html, {
  url: 'http://localhost:8080/',
  runScripts: 'outside-only',
  virtualConsole: vc,
});
const { window } = dom;
const { document } = window;

// stub what jsdom lacks
window.HTMLCanvasElement.prototype.getContext = () => null;

// execute the scripts in order (as index.html loads them)
const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
for (const src of srcs) {
  const code = fs.readFileSync(path.join(ROOT, src), 'utf8');
  try {
    window.eval(code);
  } catch (e) {
    console.error('script failed: ' + src + ' :: ' + e.message);
    process.exit(1);
  }
}
// jsdom fires DOMContentLoaded asynchronously after construction - the app's
// own listener catches it (no manual dispatch: that would double-init).

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let passed = 0, failed = 0;
async function ok(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name + ' :: ' + e.message); }
}

function rowValues(i) { // grid row i (1-based) -> cell texts
  return [...$('gridValues').tBodies[0].rows[i - 1].children].map(td => td.textContent);
}

async function main() {
  await ok('app initializes on DOMContentLoaded (table + WASM badge)', async () => {
    for (let i = 0; i < 50; i++) {
      const tb = $('gridValues').tBodies[0];
      if (tb && tb.rows.length > 0) break;
      await sleep(50);
    }
    assert.strictEqual($('gridValues').tBodies[0].rows.length, 66);
    let logText = '';
    for (let i = 0; i < 50 && !/Расчёт:/.test(logText); i++) {
      await sleep(50);
      logText = $('logGrid').tBodies[0].textContent;
    }
    assert.ok(/Расчёт: WebAssembly/.test(logText), logText.slice(0, 200));
    assert.strictEqual(rowValues(1)[7], '0');
    assert.strictEqual(rowValues(7)[7], '120');
    assert.strictEqual(rowValues(13)[7], '240');
    assert.strictEqual(rowValues(19)[7], '240');
    assert.strictEqual(rowValues(27)[7], '0');
    assert.strictEqual(rowValues(66)[7], '240');
    assert.strictEqual($('gridCoefs').tBodies[0].rows.length, 24);
  });

  await ok('mock settings chosen BEFORE connect are applied (data mode)', async () => {
    // regression: the mode dropdown used to be silently discarded because
    // connecting created a fresh mock device in screen mode
    $('mockMode').value = 'data';
    $('mockMode').dispatchEvent(new window.Event('change'));
    $('btnConnect').click();
    await sleep(600);
    assert.strictEqual($('btnConnect').textContent, 'Отключить');
    // telemetry must reach the averagers (values update every 100 ms)
    assert.notStrictEqual($('lvMagX').textContent, '0', 'values did not update');
    assert.notStrictEqual($('lvAccZ').textContent, '0', 'values did not update');
    $('btnConnect').click(); // disconnect
    await sleep(150);
  });

  await ok('connect to mock device (screen mode shows display frames)', async () => {
    $('mockMode').value = 'screen';
    $('mockMode').dispatchEvent(new window.Event('change'));
    $('btnConnect').click();
    await sleep(400);
    assert.strictEqual($('btnConnect').textContent, 'Отключить');
    assert.notStrictEqual($('disp1').textContent, 'Подключите блок ');
  });

  await ok('"Режим передачи" switches mock to data mode, values flow', async () => {
    $('btnDataMode').click();
    await sleep(600);
    assert.notStrictEqual($('lvMagX').textContent, '0');
    assert.notStrictEqual($('lvAccZ').textContent, '0');
  });

  await ok('averaging toggle works', async () => {
    $('chkAvg').checked = true;
    $('chkAvg').dispatchEvent(new window.Event('change'));
    await sleep(300);
  });

  await ok('auto-fill table + recalc -> status Ok, coefs filled', async () => {
    $('btnAutoFill').click();
    assert.strictEqual($('lblStatusCoef').textContent, 'Ok');
    const cells = rowValues(1);
    assert.ok(cells[1] !== '' && cells[8] !== '', 'row1: ' + cells.join('|'));
    const coef = $('gridCoefs').tBodies[0].rows[0].children[1].textContent;
    assert.ok(/e[+-]\d/.test(coef), 'coef: ' + coef);
  });

  await ok('record point writes averaged values into the table', async () => {
    $('btnRecord').click(); // tableRow is 67 after auto-fill -> grid grows
    const rows = $('gridValues').tBodies[0].rows;
    assert.strictEqual(rows.length, 67);
    const cells = [...rows[66].children].map(td => td.textContent);
    assert.ok(cells[1] !== '' && cells[6] !== '', 'row67: ' + cells.join('|'));
  });

  await ok('hotkey Esc records, ~ steps back', async () => {
    const rowsBefore = $('gridValues').tBodies[0].querySelectorAll('tr.rowcur').length;
    document.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Escape' }));
    await sleep(50);
    document.dispatchEvent(new window.KeyboardEvent('keyup', { key: '`', code: 'Backquote' }));
    await sleep(50);
    assert.strictEqual($('gridValues').tBodies[0].querySelectorAll('tr.rowcur').length, 1);
  });

  await ok('echo command reaches the device (res shown)', async () => {
    $('spinEcho').value = '4321';
    $('btnEcho').click();
    await sleep(400);
    assert.strictEqual($('lblRes').textContent, '4321');
  });

  await ok('coefficient transfer runs to completion', async () => {
    $('btnSendCoef').click();
    await sleep(4200); // 24 coefs x 150 ms
    const lastCoef = $('gridCoefs').tBodies[0].rows[23].children[1].textContent;
    assert.strictEqual($('lblSendCoef').textContent, lastCoef);
    $('btnApplyCoef').click();
    await sleep(400);
    assert.strictEqual($('lblRes').textContent, '201');
    $('btnSaveCoef').click();
    await sleep(400);
    assert.strictEqual($('lblRes').textContent, '210');
  });

  await ok('import Excel fills the grid', async () => {
    const file = fs.readFileSync(path.join(ROOT, '..', 'incl_gui', 'Incl_Top_1', '2023-08-11-12345.xls'));
    const f = new window.File([file], 'test.xls');
    Object.defineProperty($('fileXls'), 'files', { value: [f] });
    $('fileXls').dispatchEvent(new window.Event('change'));
    await sleep(400);
    assert.strictEqual(rowValues(1)[1], '2266');
    assert.strictEqual($('lblStatusCoef').textContent, 'Ok');
  });

  await ok('log accumulates TX/RX entries', () => {
    const n = $('logGrid').tBodies[0].rows.length;
    assert.ok(n > 5, 'log rows: ' + n);
  });

  await ok('reconnect watchdog stays quiet in screen mode', async () => {
    // regression: display frames did not reset the watchdog, causing a
    // disconnect/reconnect churn every tick (log full of connection errors)
    $('btnClearLog').click();
    $('mockMode').value = 'screen';
    $('mockMode').dispatchEvent(new window.Event('change'));
    await sleep(6500); // > 5 s watchdog timeout
    const log = $('logGrid').tBodies[0].textContent;
    assert.ok(!/disconnect \(нет данных\)/.test(log), 'watchdog churned: ' + log.slice(0, 200));
    assert.strictEqual($('btnConnect').textContent, 'Отключить');
    $('mockMode').value = 'data';
    $('mockMode').dispatchEvent(new window.Event('change'));
    await sleep(200);
  });

  await ok('disconnect', async () => {
    $('btnConnect').click();
    await sleep(100);
    assert.strictEqual($('btnConnect').textContent, 'Подключить');
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();

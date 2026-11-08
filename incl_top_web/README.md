# Inclinometer Web — web-version of `Incl_Top_1` (Lazarus)

Migration of the Lazarus/FreePascal desktop program
`incl_gui/Incl_Top_1` to a web page.

* **UART** — Web Serial API (Chrome/Edge) + **BLE (Nordic UART Service)** for
  mobile + built-in virtual mock device
* **Excel** — read/write of the same `.xls` (BIFF8) two-sheet files as the
  original program ("Значения" + "Коэффициенты"), including the number
  formats: coefficients in **scientific notation** (`0.00000000E+00`, as
  the original `nfExp, 8`), Наклон `0.00`, Корпус/Ошибка `0.0`
* **Calibration calculation** — compiled to **WebAssembly** from Rust
  (`rust/lib.rs`), a direct port of `uCalcIncl.pas`. Optionally obfuscated
  JS build (`build.sh --minify`).
* **Mock device** — the real hardware
  (`incl_hwt31_rm3100/inclinometer`) is not available, so the protocol of
  the firmware is emulated in the browser (`js/mockdevice.js`) and as an
  external virtual serial port (`tools/mock_serial.py`).

## Quick start

```sh
cd webapp
python3 serve.py            # http://localhost:8080/
```

Open http://localhost:8080/ in **Chrome** or **Edge** (Web Serial requires
a secure context — `http://localhost` works). `index.html` also opens from
`file://` (the WASM module is embedded as base64), but the local server is
the recommended way.

### Demo without hardware (mock device)

**Note:** `tools/mock_serial.py` is *not* needed here — it is an
independent, optional simulator of an external serial device (see below).
The browser has its own built-in mock device.

1. The port list defaults to **«Виртуальный порт (мок-устройство)»** — press
   **«Подключить»**.
2. The mock starts in *screen mode* (two green display lines, like the
   control unit) — the big numbers only change in data mode. Switch either
   with **«Режим передачи»** or the «Мок-устройство» panel dropdown
   **«Режим: Передача данных»** (works before or after connecting).
3. Open the «Мок-устройство» panel: auto-rotate, noise level, or set the
   pose manually — azimuth of inclination, borehole inclination, body roll
   (PCB rotation in the tube). **«Автозаполнение таблицы»** fills the
   66-row calibration table with simulated measurements.
4. **«Пересчитать»** computes the coefficients (status `Ok`), inspect the
   «Значения» / «Коэффициенты» tabs, then **«Экспорт...»** to save an `.xls`
   compatible with the original program.
5. Coefficient workflow: **«2. Отправить коэф»** streams all 24
   coefficients to the device, **«3. Применить»**, **«4. Сохранить»**.

### Real device

1. Select **«Выбрать порт... (Web Serial)»**, pick the USB-UART adapter
   (CH340/PL2303 — no drivers needed in the browser), set the speed
   (19200 as in `setting.ini`), press **«Подключить»**.
2. Everything else works as in the original: hotkeys **Esc** = record
   point, **~** = step back, «Автоподключение», logging, etc.

### BLE device (Nordic UART / CH592 BLE UART)

For wireless modules select **«Выбрать BLE-устройство...»** and press
«Подключить» — the browser device picker opens. Two UART profiles are
detected automatically:

* **Nordic UART (NUS)** — service `6E400001-B5A3-F393-E0A9-E50E24DCCA9E`,
  TX notify `…:0003`, RX write `…:0002` (nRF51/nRF52 firmwares);
* **BLE UART (FFE0/FFE1)** — service `0000FFE0-…`, single characteristic
  `0000FFE1-…` for write + notify (CH592/JDY «ble_uart» clones — e.g. a
  module named `ch592_ble_uart`).
* The byte stream is identical to the serial transport (25-byte telemetry
  frames + CRLF, `%%` display frames, 7-byte commands); GATT writes are
  chunked to 20 bytes (default MTU) and fragmented notifications are
  reassembled by the parser automatically.
* Works in **Chrome/Edge on desktop** (with a BLE adapter) and **Chrome on
  Android**. **Not available on iOS** — Apple's WebKit has no Web
  Bluetooth, so iPhone users need the serial/wireless bridge or the mock.
* After the first pairing the device is remembered — «Автоподключение»
  reconnects without the picker (link loss is logged as «BLE: связь
  потеряна»).
* If the firmware does not advertise the service UUID in its advertising
  packet, the picker lists all devices (the service is requested as
  optional), so just pick your device by name.

### Mobile / field work

The layout adapts to phones (`≤ 820 px`): single-column, touch-sized
controls, and a **fixed bottom action bar** with the field actions —
«Записать точку», «Шаг назад», «Место». Practical extras:

* **Экран не гасить** (Wake Lock) — the screen stays on while working,
  re-acquired automatically after switching back to the tab;
* **haptic feedback** — a short vibration on record/step-back;
* **installable + offline** — PWA (`manifest.json`, `sw.js`): add to home
  screen and the app (WASM + SheetJS included) works without network in
  the field;
* on Android use **BLE** (Web Serial is desktop-only).

### External serial mock (optional)

```sh
python3 tools/mock_serial.py          # prints e.g. /dev/pts/3
```

Creates a virtual serial port speaking the same protocol (telemetry
frames, screen mode, command responses). Useful with `pyserial`,
`minicom`/`socat`, or integration tests.

**Note:** the browser does not see this port. Chrome's Web Serial chooser
lists real USB-UART adapters (and on Linux some `/dev/tty*` devices), but
usually **not** a plain pty — so "Выбрать порт..." will not show
`/dev/pts/3`. To exercise the web app with a device, use either the
built-in «Виртуальный порт» or a real USB-UART adapter (CH340/PL2303).

### Troubleshooting

* **Не появляется окно выбора порта (Web Serial)** — флаг не нужен
  (Chrome ≥ 89, работает по умолчанию). Проверьте по порядку:
  1. страница открыта как `http://localhost:8080/`, а **не** по IP или
     имени хоста (иначе Web Serial недоступен — в списке портов вместо
     «Выбрать порт...» будет «Web Serial недоступен»);
  2. окно выбора — **отдельное окно Chrome**, оно часто открывается ПОД
     главным окном или на другом рабочем столе: смотрите Alt-Tab/панель
     задач. Кнопка при этом меняется на «Выбор порта...»;
  3. в консоли DevTools выполните `navigator.serial` (должен быть объект)
     и `location.isSecureContext` (должно быть `true`);
  4. Chromium из **snap/flatpak** и очень старые версии (< 89) — Web Serial
     там может отсутствовать; ставьте обычный Chrome/Edge;
  5. политика предприятия `chrome://policy` → `DefaultSerialGuardSetting`
     не должна быть "Block".
* **В консоли сообщения «Chooser dialog is not displaying a port blocked by
  the Serial blocklist…»** — это нормально: Chrome перечисляет
  Bluetooth-устройства (мышь, клавиатура, телефон) как кандидатов в
  «последовательные порты» и скрывает служебные. Не ошибки.
* **Values don't change** — the mock starts in *screen mode* (only the two
  green display lines move). Switch to data mode with «Режим передачи» or
  the panel dropdown; the big numbers then update ~10×/s.
* **«Ошибка подключения» repeats** — auto-reconnect («Автоподключение»)
  retries only granted ports and the virtual port, with a 5 s cooldown.
  «Выбрать порт... (Web Serial)» is never retried automatically: the
  browser device chooser requires a click. Uncheck «Автоподключение» to
  silence retries entirely.
* **Web Serial option missing** — use Chrome/Edge on `http://localhost`
  (or https); Firefox and Safari do not support Web Serial.

## Feature map (Lazarus → web)

| Lazarus (`uMain.pas`) | Web |
|---|---|
| `LazSerial` COM-port | `js/serial.js` — Web Serial API + `MockPort`; `js/ble.js` — BLE (Nordic UART) |
| `Srl1RxData` frame parser (25 B + CRLF, CRC8) | `js/protocol.js` `StreamParser` |
| `fpspreadsheet` `.xls` import/export | `js/xlsio.js` (SheetJS, BIFF8) |
| `ucalcincl.pas` (`getCoefIncl`, matutils) | `wasm/calc.wasm` (Rust) + JS fallback |
| `ugradientcolor.pas` | `js/colors.js` |
| moving average `myType` | `js/avg.js` |
| `setting.ini` | `localStorage` |
| screen-mode `%%` frames | `js/mockdevice.js` / parser |
| buttons `*`+`$`, `*`+`X` (zero / data mode) | same commands |

## Device geometry (single PCB in the tube body)

The magnetometer and the accelerometer are mounted on **one PCB**, rigidly
fixed inside the tube body of the borehole instrument. The device measures
**borehole inclination** (tilt of the tube from vertical) and the **azimuth
of that inclination** (the horizontal direction in which the borehole
deviates from vertical). Consequences, all implemented in the mock and
consumed by the calibration:

* rotation around the vertical (azimuth) turns **only** the magnetometer —
  gravity does not see it;
* borehole inclination (tilt) turns both sensors;
* body rotation (крен) around the tube axis turns **both sensors by the
  same angle** — the accelerometer gives it
  (`kr = -atan2(ay, ax)`, `roll = -kr`), and `getCoefIncl` derotates the
  calibrated field by exactly that angle before computing the azimuth.

This single-PCB coupling is the reason the calibration can compute the
theoretical field orientation from gravity alone
(`incl = atan2(sqrt(ax²+ay²), -az)`) and apply the same rotation to the
magnetometer model. The tests in `tests/test_core.js` assert the coupling
explicitly: body rotation rotates the x/y of both sensors by the same angle
(z components invariant), azimuth changes only the magnetometer, and the
calibration recovers "Корпус" from gravity alone.

Angles: borehole inclination 0…90°, azimuth of inclination 0…359°,
**поворот корпуса («Корпус») — always 0…359°, positive only** (the old
Pascal output and the old firmware signed it via atan2, −180…180; the web
version normalizes to 0…359 — mock, calculation and display alike).

## Protocol (as implemented in the firmware)

* Device → host: 25 bytes + `CRLF`:
  mag x/y/z (int16 BE), heading×10, incl×100, roll×10, acc x/y/z,
  res/res1/res2, CRC8 (poly `0x31`, init `0xFF`, no xorout; check vector
  `31 32 33 34 35` → `9D`).
* Screen mode: 32 text chars + `%%` (2 × 16-char lines).
* Host → device: 7 bytes `AA cmd d0 d1 d2 d3 cs`,
  `cs = (0x0F + sum(bytes 0..5)) & 0xFF`.
  Commands: `100..123` write coefficient (float LE), `200` echo,
  `201` apply, `202` read buffer, `210` save EEPROM, `211` load,
  `215` read coefficient. Response goes to `res/res1/res2` of the
  telemetry; errors → `res = 777`.
* The checksum mismatch and header check follow `src/code.c` of the
  firmware; the accelerometer scale is 2048 LSB = 1g (matches real data).

## Calculation core (WebAssembly)

* `rust/lib.rs` — port of `getCoefIncl`: least-squares fit of the 4×3
  magnetometer correction matrix (normal equations + 4×4 inversion) and
  per-point azimuth error, exactly like the Pascal original
  (`MAGN_ANGLE = 70°` for Ust-Kamenogorsk).
* `./build.sh` — rebuilds `wasm/calc.wasm` and embeds it into
  `js/calc-wasm.js` (base64). Requires
  `rustup target add wasm32-unknown-unknown`.
* C ABI: `calc_alloc/calc_free/calc_run` (f64 arrays, no wasm-bindgen).
* Verified against the original program: for the real file
  `2023-08-11-12345.xls` the computed incl/roll/err and all coefficients
  match the Pascal output to ~1e-13 (see tests).
* If WebAssembly is unavailable, `js/calc.js` transparently falls back to
  the same algorithm in JavaScript.

### Obfuscation (optional)

```sh
./build.sh --minify     # esbuild minify + javascript-obfuscator on js/min/
```

The calculation itself lives in the WASM binary (not human-readable JS);
`--minify` additionally obfuscates the UI/protocol sources.

## Tests

```sh
node tests/test_core.js   # protocol, CRC8, mock device, WASM math, Excel I/O
node tests/test_ui.js     # end-to-end UI flow in jsdom (needs: cd tests && npm i)
```

35 tests, including:

* CRC8 control vector + random buffers vs bitwise reference;
* frame parser reassembly from fragmented/noisy streams;
* command responses of the mock device (echo, coef write/read, bad CS);
* BLE GATT chunking (20-byte writes) and NUS constants;
* **single-PCB geometry**: body rotation turns both sensors by the same
  angle, azimuth turns only the magnetometer, roll recovered from gravity;
* WASM ≡ JS fallback (1e-6) and WASM ≡ original Lazarus output
  (regression on a real measurement file);
* Excel export/import round-trip, scientific coefficient format in the
  BIFF8 records, and import of real old `.xls` files;
* calibration of simulated distorted sensor data (error level 1-3° —
  same as the real device, limited by int16 quantization at small tilts);
* Excel export/import round-trip and import of real old `.xls` files;
* full UI workflow: connect mock → data mode → auto-fill → recalc →
  record points (Esc/~) → send coefficients → apply/save → import xls.

## Layout

```
webapp/
  index.html            UI (mirrors the Lazarus form, Russian labels)
  css/app.css
  js/protocol.js        CRC8, frames, commands        (from uMain.pas)
  js/avg.js             moving average                (myType)
  js/colors.js          gradients                     (ugradientcolor.pas)
  js/mockdevice.js      device simulator
  js/serial.js          Web Serial + mock transports
  js/ble.js             BLE transport (Nordic UART, Web Bluetooth)
  js/xlsio.js           .xls import/export            (fpspreadsheet)
  js/calc.js            WASM loader + JS fallback
  js/app.js             UI wiring                     (uMain.pas)
  js/calc-wasm.js       generated: WASM as base64
  wasm/calc.wasm        generated: calculation core
  rust/lib.rs           calculation source (Rust)
  sw.js, manifest.json  PWA: offline cache + install manifest
  icons/                app icons (generated)
  vendor/xlsx.full.min.js  SheetJS (MIT)
  tools/mock_serial.py  external serial device simulator
  serve.py              localhost HTTP server
  tests/                node test suite
  help.pdf              the original «Справка»
```

## Notes / differences from the original

* Settings (port, speed, checkboxes like «Усреднять за 20 значений»,
  «Автоподключение», «Наклон углами») are stored in the **browser
  localStorage** under the key `inclweb` — inspect in DevTools →
  Application → Local Storage, reset with
  `localStorage.removeItem('inclweb')`.
* Поворот корпуса («Корпус») is normalized to **0…359** (positive); the
  original Pascal program and the old firmware produced signed values.

* The `testCode1` bug of the original parser (byte `c[11]` instead of
  `c[21]`) is fixed here.
* Excel number formats: SheetJS CE cannot write number formats to BIFF8,
  so `js/xlsio.js` patches the workbook stream after writing (FORMAT/XF
  records written exactly as fpspreadsheet does - UTF-16 format strings,
  cell XFs - plus BOUNDSHEET/INDEX pointer fixups). Verified by rendering
  the export with LibreOffice: coefficients show as `1.17318265E-04`.
* «Записывать в файл» accumulates `out.txt` in memory — download it with
  the «Скачать out.txt» button (browsers cannot write files silently).
* Auto-reconnect defaults to 5 s without data (as `tmrReconnect = 50` ×
  100 ms in the original).
* Coefficients are sent one per 150 ms (the original sent 1 per second).
* «Наклон углами» (ADIS16201 mode, `90*(1+az/16384)`) is kept as in the
  original; the mock device generates data for the vector mode
  (as in your real `.xls` files).

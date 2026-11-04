# 🔌 WebUSB LED, Button & BMP Speed Test (WCH)

A WebUSB control and file-transfer page for the CH32L103 / CH592F / CH585M /
CH32V307 demo firmware (https://github.com/fvlb/wch_web_usb_demo): drag a
slider to set LED brightness and watch button-press events show up live in
the log — no drivers required on any OS, thanks to the firmware's combined
Microsoft OS 2.0 + WebUSB BOS descriptors.

The boards speak the **same control/file protocol**. File size is queried from
the device and image dimensions are parsed from its BMP header; the CH585's
current approximately 10 MiB image is supported alongside older images.

Original board pin examples:

| Board    | LED pin                          | Button pin              |
|----------|-----------------------------------|--------------------------|
| CH32L103 | PB8 (TIM4_CH3 hardware PWM)        | PA1                      |
| CH592F   | PA4 (TMR1 software PWM)            | PB22 (chip's BOOT pin)   |

## Firmware & protocol

Firmware source: https://github.com/fvlb/wch_web_usb_demo.

| Request / Event     | Direction              | Details                                            |
|----------------------|------------------------|-----------------------------------------------------|
| `SET_LED`            | Host→Device, Vendor    | `bRequest=0x02`, `wValue`=brightness 0..255         |
| `GET_LED`            | Device→Host, Vendor    | `bRequest=0x03`, returns 1 byte = brightness        |
| `GET_VERSION`        | Device→Host, Vendor    | `bRequest=0x05`, returns 3 bytes major/minor/patch  |
| `SET_DEBOUNCE_MS`    | Host→Device, Vendor    | `bRequest=0x06`, `wValue`=debounce interval (ms)    |
| `GET_FILE_SIZE`      | Device→Host, Vendor   | `bRequest=0x09`, 4-byte little-endian file length |
| `START_FILE_XFER`    | Host→Device, Vendor   | `bRequest=0x0A`, restart EP2 BMP stream |
| Button-press event   | Device→Host, **EP1 IN interrupt** | 4 bytes little-endian `uint32` = ms since boot |

VID/PID: `0x1209` / `0x0001` (pid.codes test allocation).

## Requirements

Chrome/Edge desktop, served over HTTPS or `localhost`.

## Troubleshooting

### Download stuck near 93% with the larger CH585 image

The firmware can finish on a full 512-byte USB packet without sending an extra
zero-length packet (ZLP). An oversized final `transferIn()` then waits for data
that does not belong to the file. The downloader now uses 64 KiB reads capped
to `fileSize - received`, continues after the initial 54-byte short header, and
does not post an extra read at EOF. It also updates image stride from the header
and samples the full height when rendering tall images.

After updating the page, **hard-refresh and reconnect the device** to cancel any
old pending read. No firmware reflash is required for this browser-side fix.
The header displays the current `fvlb/fvlb.github.io` main-branch commit hash.

### "Access denied" on Connect

The OS kernel driver is claiming the device before the browser can.
On Linux, use the **🐧 Copy udev Rule** button (pre-filled with this
device's VID/PID, `1209:0001`), save the rule to `/etc/udev/rules.d/`,
then run:

```bash
sudo udevadm control --reload-rules && sudo udevadm trigger
```

On Windows, no driver installation should be needed at all — the
firmware's Microsoft OS 2.0 descriptors make Windows auto-bind
`winusb.sys`. If a stale driver is already bound, use
[Zadig](https://zadig.akeo.ie/) to switch it to WinUSB.

### Device not listed in picker

Make sure the device is physically connected, and on Linux, that the udev
rule is installed and the device has been replugged.

## Local checks

No npm packages are required; use Node.js 18 or newer from the repository root:

```sh
node --check webusb-led/app.js
node --test webusb-led/tests/download.test.cjs
```

Tests execute the real page script against mocked DOM/WebUSB boundaries. They
cover repeated complete 10 MiB downloads with no final ZLP, the old 3 MiB image,
short reads and nonzero DataView offsets, dynamic dimensions/stride, preview
height, corruption reporting and disconnected-state button behavior. A mock
throws when a terminal read would wait forever, so that regression fails rather
than hanging the test. Actual browser/USB performance still depends on the host.

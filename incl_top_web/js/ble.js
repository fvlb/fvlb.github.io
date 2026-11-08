// BLE transport via Web Bluetooth - Nordic UART Service (NUS) and the
// common "BLE UART" clones (CH592/JDY, service FFE0).
//
//   Nordic UART (nRF52 etc.):
//     Service:        6E400001-B5A3-F393-E0A9-E50E24DCCA9E
//     RX (write):     6E400002-...   host -> device
//     TX (notify):    6E400003-...   device -> host
//   BLE UART (CH592/JDY "ble_uart"):
//     Service:        0000FFE0-0000-1000-8000-00805F9B34FB
//     RX+TX:          0000FFE1-...   write + notify on one characteristic
//
// The same byte stream as the serial transports: telemetry frames
// (25 B + CRLF), '%%' display frames, 7-byte commands.  GATT writes are
// limited to 20 bytes by the default MTU, so commands are sent in chunks
// (they are 7 bytes anyway); notifications may arrive fragmented - the
// StreamParser handles that.
//
// Requires Chrome/Edge/Android Chrome on https or localhost.  Web
// Bluetooth is NOT available on iOS (Safari/Chrome use WebKit).
(function (global) {
  'use strict';

  var NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  var NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // write
  var NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // notify
  var FFE0_SERVICE = '0000ffe0-0000-1000-8000-00805f9b34fb';
  var FFE1_CHAR = '0000ffe1-0000-1000-8000-00805f9b34fb'; // write + notify
  var GATT_CHUNK = 20; // default ATT MTU - 3

  // split a byte block into GATT-sized write chunks
  function bleChunk(bytes, size) {
    var max = size || GATT_CHUNK;
    var out = [];
    for (var i = 0; i < bytes.length; i += max) {
      out.push(bytes.subarray(i, Math.min(i + max, bytes.length)));
    }
    return out;
  }

  // set up one of the two known UART profiles: {rx, tx, name}
  function setupUart(service) {
    var uuid = (service.uuid || '').toLowerCase();
    if (uuid === NUS_SERVICE) {
      return Promise.all([
        service.getCharacteristic(NUS_RX),
        service.getCharacteristic(NUS_TX)
      ]).then(function (c) {
        return { rx: c[0], tx: c[1], name: 'Nordic UART' };
      });
    }
    return service.getCharacteristic(FFE1_CHAR).then(function (c) {
      return { rx: c, tx: c, name: 'BLE UART (FFE0)' };
    });
  }

  function BlePort(device) {
    this.device = device;
    this.onBytes = null;
    this.onDisconnected = null;
    this.isOpen = false;
    this._rx = null;
    this._tx = null;
    this._uartName = '';
    this._onValue = null;
    this._onGattLost = null;
  }

  BlePort.prototype.open = function () {
    var self = this;
    return (this.device.gatt.connect())
      .then(function (server) {
        // prefer Nordic UART, fall back to the FFE0 "BLE UART" clones
        return server.getPrimaryService(NUS_SERVICE)
          .catch(function () { return server.getPrimaryService(FFE0_SERVICE); })
          .catch(function () {
            // neither profile: list what the device actually exposes
            return server.getPrimaryServices().then(function (svcs) {
              var list = svcs.map(function (s) { return s.uuid; }).join(', ');
              throw new Error('нет UART-сервиса (NUS 6E400001 / FFE0); найдены сервисы: ' +
                (list || 'ничего — проверьте optionalServices'));
            });
          });
      })
      .then(function (service) {
        return setupUart(service);
      })
      .then(function (uart) {
        self._rx = uart.rx;
        self._tx = uart.tx;
        self._uartName = uart.name;
        self._onValue = function (ev) {
          var v = ev.target.value; // DataView
          if (self.onBytes) {
            self.onBytes(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
          }
        };
        self._tx.addEventListener('characteristicvaluechanged', self._onValue);
        self._onGattLost = function () {
          self.isOpen = false;
          if (self.onDisconnected) self.onDisconnected();
        };
        self.device.addEventListener('gattserverdisconnected', self._onGattLost);
        return self._tx.startNotifications();
      })
      .then(function () {
        self.isOpen = true;
      });
  };

  BlePort.prototype.close = function () {
    this.isOpen = false;
    try {
      if (this._tx && this._onValue) {
        this._tx.removeEventListener('characteristicvaluechanged', this._onValue);
        this._tx.stopNotifications();
      }
    } catch (e) { /* ignore */ }
    try {
      if (this._onGattLost) {
        this.device.removeEventListener('gattserverdisconnected', this._onGattLost);
      }
    } catch (e) { /* ignore */ }
    try {
      if (this.device.gatt && this.device.gatt.connected) this.device.gatt.disconnect();
    } catch (e) { /* ignore */ }
    return Promise.resolve();
  };

  BlePort.prototype.write = function (bytes) {
    var self = this;
    if (!this.isOpen || !this._rx) return Promise.resolve();
    var chunks = bleChunk(bytes);
    var chain = Promise.resolve();
    chunks.forEach(function (part) {
      chain = chain.then(function () {
        var copy = new Uint8Array(part); // detached-buffer safety
        if (self._rx.writeValueWithoutResponse) {
          return self._rx.writeValueWithoutResponse(copy);
        }
        return self._rx.writeValue(copy); // older API
      });
    });
    return chain.catch(function () { /* link loss: watchdog handles it */ });
  };

  BlePort.prototype.info = function () {
    return 'BLE: ' + (this.device.name || 'устройство') +
      (this._uartName ? ' [' + this._uartName + ']' : '');
  };

  function bleSupported() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth;
  }

  // must be called from a user gesture (button click)
  function requestBleDevice() {
    // acceptAllDevices: some NUS firmwares do not advertise the service
    // UUID, which would hide them from a service filter
    return navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [NUS_SERVICE, FFE0_SERVICE]
    });
  }

  var T = global.Transports = global.Transports || {};
  T.BlePort = BlePort;
  T.bleSupported = bleSupported;
  T.requestBleDevice = requestBleDevice;
  T.bleChunk = bleChunk;
  T.NUS_SERVICE = NUS_SERVICE;
  T.FFE0_SERVICE = FFE0_SERVICE;
})(typeof window !== 'undefined' ? window : globalThis);

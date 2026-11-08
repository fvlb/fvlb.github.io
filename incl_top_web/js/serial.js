// Transport abstraction: real serial port via the Web Serial API or the
// built-in virtual mock device.  Web Serial requires Chrome/Edge and a
// secure context (localhost / https / file://).
(function (global) {
  'use strict';

  // ---------- virtual port (mock device) ----------
  function MockPort(device) {
    // shared device: mock panel settings survive connect/disconnect
    this.device = device || new global.MockDevice();
    this.onBytes = null;
    this.isOpen = false;
    this._timer = null;
    var self = this;
    this.device.onOut = function (bytes) {
      if (self.onBytes) self.onBytes(bytes);
    };
  }

  MockPort.prototype.open = function () {
    var self = this;
    this.isOpen = true;
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(function () {
      if (self.isOpen) self.device.tick(50);
    }, 50);
    return Promise.resolve();
  };

  MockPort.prototype.close = function () {
    this.isOpen = false;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    return Promise.resolve();
  };

  MockPort.prototype.write = function (bytes) {
    if (this.isOpen) this.device.write(bytes);
    return Promise.resolve();
  };

  MockPort.prototype.info = function () {
    return 'Виртуальный порт (мок-устройство)';
  };

  // ---------- Web Serial ----------
  function WebSerialPort(port) {
    this.port = port;
    this.onBytes = null;
    this.isOpen = false;
    this._reader = null;
    this._keepReading = false;
  }

  WebSerialPort.prototype.open = function (baudRate) {
    var self = this;
    return this.port.open({ baudRate: baudRate || 19200 }).then(function () {
      self.isOpen = true;
      self._keepReading = true;
      self._reader = self.port.readable.getReader();
      (function readLoop() {
        if (!self._keepReading || !self._reader) return;
        self._reader.read().then(function (res) {
          if (res.value && self.onBytes) self.onBytes(res.value);
          if (res.done || !self._keepReading) {
            self.isOpen = false;
            try { self._reader.releaseLock(); } catch (e) {}
            self._reader = null;
          } else {
            readLoop();
          }
        }).catch(function () {
          self.isOpen = false;
          try { self._reader.releaseLock(); } catch (e) {}
          self._reader = null;
        });
      })();
    });
  };

  WebSerialPort.prototype.close = function () {
    this._keepReading = false;
    this.isOpen = false;
    try {
      if (this._reader) {
        this._reader.cancel();
        this._reader.releaseLock();
      }
    } catch (e) { /* ignore */ }
    this._reader = null;
    return this.port.close().catch(function () {});
  };

  WebSerialPort.prototype.write = function (bytes) {
    if (!this.isOpen || !this.port.writable) return Promise.resolve();
    var w = this.port.writable.getWriter();
    return w.write(bytes).then(function () { w.releaseLock(); },
                               function () { try { w.releaseLock(); } catch (e) {} });
  };

  WebSerialPort.prototype.info = function () {
    var i = this.port.getInfo ? this.port.getInfo() : {};
    return 'Serial 0x' + ((i.usbVendorId || 0) >>> 0).toString(16) +
           ':0x' + ((i.usbProductId || 0) >>> 0).toString(16);
  };

  function webSerialSupported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  // Request a port interactively (shows the browser device chooser).
  function requestWebSerialPort() {
    return navigator.serial.requestPort();
  }

  global.Transports = {
    MockPort: MockPort,
    WebSerialPort: WebSerialPort,
    webSerialSupported: webSerialSupported,
    requestWebSerialPort: requestWebSerialPort
  };
})(typeof window !== 'undefined' ? window : globalThis);

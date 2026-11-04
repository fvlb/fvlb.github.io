'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { performance } = require('node:perf_hooks');

const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function image(width, height) {
  const bytes = new Uint8Array(54 + width * height * 3);
  const header = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  header.setUint32(2, bytes.length, true);
  header.setUint32(10, 54, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, width, true);
  header.setInt32(22, height, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);
  for (let row = 0; row < height; row++) {
    const actual = height - 1 - row;
    for (let col = 0; col < width; col++) {
      const offset = 54 + (row * width + col) * 3;
      bytes[offset] = Math.floor(col * 255 / (width - 1));
      bytes[offset + 1] = Math.floor(actual * 255 / (height - 1));
      bytes[offset + 2] = (col + actual) & 255;
    }
  }
  return bytes;
}

function environment(bytes, { packet = 512, shortLimit = Infinity, disconnect = false } = {}) {
  const elements = new Map();
  let painted;
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      disabled: false, textContent: '', innerHTML: '', style: {}, width: 128, height: 128,
      appendChild() {}, addEventListener() {}, classList: { add() {}, remove() {} },
      getContext() {
        return {
          createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
          putImageData(value) { painted = value.data; },
        };
      },
    });
    return elements.get(id);
  }
  let position = 0;
  let starts = 0;
  const reads = [];
  const context = vm.createContext({
    console, performance, setTimeout, clearTimeout, Uint8Array, DataView,
    document: { getElementById: element, createElement: () => element(Symbol()), addEventListener() {} },
    navigator: {},
    fetch: async () => ({ json: async () => ({}) }),
  });
  const device = {
    async controlTransferIn(setup, length) {
      assert.equal(setup.request, 9);
      assert.equal(length, 4);
      const size = new DataView(new ArrayBuffer(4));
      size.setUint32(0, bytes.length, true);
      return { status: 'ok', data: size };
    },
    async controlTransferOut(setup) {
      assert.equal(setup.request, 10);
      starts++;
      position = 0;
      return { status: 'ok' };
    },
    async transferIn(endpoint, requested) {
      assert.equal(endpoint, 2);
      if (disconnect) {
        vm.runInContext('state.connected = false; state.device = null;', context);
        throw new Error('Device disconnected');
      }
      const remaining = bytes.length - position;
      // Without a ZLP, an overlong read ending on a full USB packet never
      // completes. Throw here instead of leaving the regression test hanging.
      if (requested > remaining && remaining % packet === 0) {
        throw new Error(`Oversized terminal USB read would hang: ${requested} > ${remaining}`);
      }
      const actual = position === 0 ? 54 : Math.min(requested, remaining, shortLimit);
      reads.push({ position, requested, actual });
      // WebUSB DataView is not required to start at byteOffset zero.
      const storage = new Uint8Array(actual + 7);
      storage.set(bytes.subarray(position, position + actual), 7);
      position += actual;
      return { status: 'ok', data: new DataView(storage.buffer, 7, actual) };
    },
  };
  context.device = device;
  vm.runInContext(app, context);
  vm.runInContext('state.device = device; state.connected = true;', context);
  return {
    run: () => vm.runInContext('downloadAndVerifyFile()', context),
    element, reads, get painted() { return painted; }, get starts() { return starts; },
  };
}

test('10 MiB BMP finishes without a final ZLP and can be downloaded again', async () => {
  const env = environment(image(1024, 3413));
  for (let run = 0; run < 2; run++) {
    await env.run();
    assert.match(env.element('download-progress').textContent, /Done: .*verification OK/);
    assert.equal(env.element('btn-download').disabled, false);
    assert.equal(env.reads.at(-1).requested, 64512);
    assert.equal(env.reads.at(-1).actual, 64512);
  }
  assert.equal(env.starts, 2);
  assert.equal(env.reads[0].actual, 54);
});

test('the previous 3 MiB BMP remains supported', async () => {
  const env = environment(image(1024, 1024));
  await env.run();
  assert.match(env.element('download-progress').textContent, /verification OK/);
  assert.equal(env.reads.at(-1).requested, 65536);
});

test('dimensions, row stride and tall/non-square preview come from the header', async () => {
  const env = environment(image(16, 8), { packet: 64, shortLimit: 64 });
  await env.run();
  assert.match(env.element('download-progress').textContent, /verification OK/);
  assert.deepEqual(Array.from(env.painted.slice(-4)), [22, 255, 255, 255]);
  assert.equal(env.reads.at(-1).requested, 64);
});

test('a corrupted payload is reported as a verification failure', async () => {
  const bytes = image(16, 8);
  bytes[100] ^= 1;
  const env = environment(bytes);
  await env.run();
  assert.match(env.element('download-progress').textContent, /1 byte mismatches/);
});

test('disconnect does not re-enable the download button', async () => {
  const env = environment(image(16, 8), { disconnect: true });
  await env.run();
  assert.match(env.element('download-progress').textContent, /Error: Device disconnected/);
  assert.equal(env.element('btn-download').disabled, true);
});

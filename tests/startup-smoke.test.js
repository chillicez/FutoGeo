'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

test('all renderer scripts declared in index.html load cleanly in order without hoisting/TDZ errors', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 10, 'expected modular renderer scripts in index.html');

  const noop = () => {};
  const fakeEl = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'style') return { setProperty: noop };
        if (prop === 'classList') return { toggle: noop, add: noop, remove: noop, contains: () => false };
        if (prop === 'children') return [];
        return noop;
      },
    }
  );
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    window: null,
    globalThis: null,
    document: {
      readyState: 'loading',
      addEventListener: noop,
      getElementById: () => fakeEl,
      querySelector: () => fakeEl,
      querySelectorAll: () => [],
      body: fakeEl,
    },
    navigator: { platform: 'Win32' },
    L: { map: () => ({}), tileLayer: () => ({}), GridLayer: { extend: () => function () {} } },
    Intl,
    Date,
    Math,
    Map,
    Set,
    Promise,
    URL,
    encodeURIComponent,
    decodeURIComponent,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  for (const rel of scripts) {
    if (rel.startsWith('vendor/')) continue;
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  }

  assert.equal(typeof sandbox.init, 'function');
  assert.equal(typeof sandbox.cloneSettings, 'function');
  assert.equal(typeof sandbox.buildFilmstrip, 'function');
  assert.equal(typeof sandbox.initMap, 'function');
  assert.equal(typeof sandbox.handleOpenFolder, 'function');
  assert.equal(typeof sandbox.enterTrackMapPreview, 'function');
  assert.equal(typeof sandbox.returnFromTrackMapPreviewToDialog, 'function');
  assert.equal(typeof sandbox.isTrackMapPreviewActive, 'function');

  // 回归测试：打开设置并来回切换「通用」与「地图服务」标签页，未作任何修改时不应误判为 dirty
  sandbox.openSettings('general');
  assert.equal(sandbox.settingsIsDirty(), false, 'should not be dirty right after openSettings');
  sandbox.switchSettingsTab('map');
  assert.equal(sandbox.settingsIsDirty('general'), false, 'general tab should not become dirty after switching away');
  assert.equal(sandbox.settingsIsDirty('map'), false, 'map tab should not be dirty upon switching in');
  sandbox.switchSettingsTab('general');
  assert.equal(sandbox.settingsIsDirty('map'), false, 'map tab should not become dirty after switching away');
  assert.equal(sandbox.settingsIsDirty(), false, 'overall settings should remain clean without user edits');
});

// The three-place IPC contract (preload channel <-> main handle <-> ReaderAPI type)
// is the single failure mode that no runtime test catches. Guard it statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Channels that are events or local helpers, never IPC invokes.
// setZoom is a renderer-local capability (webFrame), not an IPC channel.
const NOT_CHANNELS = new Set(['pathForFile', 'onProgress', 'onNotionProgress', 'onExternalOpen', 'setZoom']);

function preloadChannels() {
  const source = read('electron/preload.cjs');
  const list = source.match(/const methods = \[([\s\S]*?)\]/);
  assert.ok(list, 'the preload methods list could not be parsed');
  const fromList = [...list[1].matchAll(/'([A-Za-z0-9]+)'/g)].map(match => match[1]);
  const dynamic = source.match(/for \(const name of \[([^\]]*)\]\) api\[name\]/);
  assert.ok(dynamic, 'the preload dynamic channels could not be parsed');
  const fromLoop = [...dynamic[1].matchAll(/'([A-Za-z0-9]+)'/g)].map(match => match[1]);
  const fromAssignments = [...source.matchAll(/^api\.([A-Za-z0-9]+) = /gm)].map(match => match[1]);
  return [...fromList, ...fromLoop, ...fromAssignments].filter(name => !NOT_CHANNELS.has(name));
}

function mainHandles() {
  const source = read('electron/main.cjs');
  // protocol.handle('reader', ...) registers the custom scheme, not an IPC channel.
  return [...source.matchAll(/[^.]handle\('([A-Za-z0-9]+)'/g)].map(match => match[1]).filter(name => name !== 'reader');
}

function apiMembers() {
  const source = read('src/types.ts');
  const start = source.indexOf('export interface ReaderAPI {');
  assert.ok(start >= 0, 'ReaderAPI could not be found');
  const end = source.indexOf('\n}', start);
  const body = source.slice(start, end);
  return [...body.matchAll(/^\s{2}([a-zA-Z0-9]+)\(/gm)].map(match => match[1]);
}

test('every preload channel has a main-process handler', () => {
  const handles = new Set(mainHandles());
  const missing = preloadChannels().filter(name => !handles.has(name));
  assert.deepEqual(missing, [], 'channels without a handler: ' + missing.join(', '));
});

test('every main-process handler is exposed through the preload', () => {
  const channels = new Set(preloadChannels());
  const missing = [...new Set(mainHandles())].filter(name => !channels.has(name));
  assert.deepEqual(missing, [], 'handlers without a channel: ' + missing.join(', '));
});

test('every ReaderAPI member is backed by a preload channel', () => {
  const channels = new Set(preloadChannels());
  const missing = apiMembers().filter(name => !channels.has(name) && !NOT_CHANNELS.has(name));
  assert.deepEqual(missing, [], 'typed methods without a channel: ' + missing.join(', '));
});

test('the document library and fullscreen reading are wired end to end', () => {
  const channels = new Set(preloadChannels());
  const handles = new Set(mainHandles());
  const api = new Set(apiMembers());
  for (const name of ['libraryFolders', 'windowMaximized']) {
    assert.ok(channels.has(name), name + ' is missing from the preload');
    assert.ok(handles.has(name), name + ' is missing from main');
    assert.ok(api.has(name), name + ' is missing from ReaderAPI');
  }
});

test('the preload exposes a path resolver for dropped files', () => {
  const source = read('electron/preload.cjs');
  assert.match(source, /webUtils\.getPathForFile/);
  assert.match(source, /const \{ contextBridge, ipcRenderer, webUtils, webFrame \} = require\('electron'\)/);
});

test('page zoom is applied in the renderer through webFrame, not IPC', () => {
  const source = read('electron/preload.cjs');
  assert.match(source, /api\.setZoom = factor => \{[\s\S]*?webFrame\.setZoomFactor\(value\)/);
  const api = new Set(apiMembers());
  assert.ok(api.has('setZoom'), 'setZoom is missing from ReaderAPI');
});

test('the parsed contracts are not empty', () => {
  assert.ok(preloadChannels().length > 30, 'the preload list looks truncated');
  assert.ok(mainHandles().length > 30, 'the handler list looks truncated');
  assert.ok(apiMembers().length > 20, 'the ReaderAPI list looks truncated');
});

// The task id is the only link between a background job in the main process and
// the renderer that shows its progress and cancels it. It travels inside the
// TaskOptions argument, whose position differs per method. A wrong slot is silent:
// progress frames get dropped and cancelTask() returns false without aborting,
// leaving the UI on "正在停止任务" until the job ends by itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TASK_OPTIONS_FIRST, takeTaskId } = require('../electron/task-token.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const TOKEN = '8f1d4d1c-0000-4000-8000-000000000001';

test('importFile keeps its leading TaskOptions and still resolves the token', () => {
  const args = [{ taskId: TOKEN }, 'C:/reports/dbs.pdf'];
  assert.equal(takeTaskId('importFile', args), TOKEN);
  // The handler signature is (_request, dropped): the options must stay in place.
  assert.deepEqual(args, [{ taskId: TOKEN }, 'C:/reports/dbs.pdf']);
});

test('methods with trailing TaskOptions resolve the token and consume it', () => {
  for (const method of ['translate', 'organize', 'chat']) {
    const args = ['document-id', { taskId: TOKEN }];
    assert.equal(takeTaskId(method, args), TOKEN, method + ' lost its token');
    assert.deepEqual(args, ['document-id'], method + ' must drop the trailing options');
  }
});

test('a missing task id never mutates the argument list', () => {
  const trailing = ['document-id', { source: 'x' }];
  assert.equal(takeTaskId('organize', trailing), undefined);
  assert.deepEqual(trailing, ['document-id', { source: 'x' }]);
  const leading = [{}, 'C:/a.pdf'];
  assert.equal(takeTaskId('importFile', leading), undefined);
  assert.deepEqual(leading, [{}, 'C:/a.pdf']);
  assert.equal(takeTaskId('translate', ['only-id']), undefined);
});

test('every ReaderAPI method that declares TaskOptions first is whitelisted', () => {
  const declared = [...read('src/types.ts').matchAll(/^\s{2}([A-Za-z0-9]+)\(task\?:TaskOptions,/gm)].map(match => match[1]);
  assert.deepEqual([...new Set(declared)].sort(), [...TASK_OPTIONS_FIRST].sort(),
    'a method moved its TaskOptions to the first argument without updating task-token.cjs');
});

test('the main process resolves tokens through the shared helper', () => {
  const source = read('electron/main.cjs');
  assert.match(source, /const \{ takeTaskId \} = require\('\.\/task-token\.cjs'\)/);
  assert.match(source, /const token = takeTaskId\(name, args\);/);
  assert.doesNotMatch(source, /args\[args\.length - 1\]\?\.taskId/, 'the inline slot guess is back');
});

test('the renderer only shows "正在停止" after the main process accepts it', () => {
  const source = read('src/App.tsx');
  assert.match(source, /if \(await api\.cancelTask\(job\.taskId\)\) \{ job\.cancelled=true; setBackground\(\{\.\.\.job\}\); \}/);
  assert.doesNotMatch(source, /job\.cancelled=true;setBackground\(\{\.\.\.job\}\);\s*\n\s*try \{ await api\.cancelTask/, 'the banner flips before main answers');
});

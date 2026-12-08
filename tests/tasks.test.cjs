const test = require('node:test');
const assert = require('node:assert/strict');
const { Tasks } = require('../electron/tasks.cjs');
const { JobWorker } = require('../electron/job-worker.cjs');

test('cancellation belongs to a task, prevents publication, and releases document locks', async () => {
  const tasks = new Tasks(); let published = false, ready;
  const started = new Promise(resolve => { ready = resolve; });
  const work = tasks.run('one', 'a', async () => {
    ready();
    await new Promise(resolve => tasks.current().controller.signal.addEventListener('abort', resolve, {once:true}));
    await tasks.commit(async () => { published = true; });
  });
  await started;
  assert.throws(() => tasks.assertWritable('a'), /后台处理/);
  tasks.assertWritable('b');
  assert.equal(tasks.cancel('old-task'), false);
  await assert.rejects(tasks.run('two', 'b', async () => {}), /已有后台任务/);
  assert.equal(tasks.cancel('one'), true);
  await assert.rejects(work, /任务已取消/);
  assert.equal(published, false); assert.equal(tasks.active, null);
  tasks.assertWritable('a');
  assert.equal(await tasks.run('two', 'a', async () => tasks.commit(async () => 42)), 42);
});

test('a cancelled task cannot cross the gap between two processing stages', async () => {
  const tasks = new Tasks(); let nextStage = false;
  await assert.rejects(tasks.run('stages', 'a', async () => {
    await Promise.resolve();
    tasks.cancel('stages');
    tasks.check();
    nextStage = true;
  }), /任务已取消/);
  assert.equal(nextStage, false);
});

test('publication is atomic with respect to cancellation', async () => {
  const tasks = new Tasks();
  await tasks.run('commit', 'a', async () => {
    await tasks.commit(async () => { assert.equal(tasks.cancel('commit'), false); });
    assert.equal(tasks.cancel('commit'), false);
  });
});

test('stopping a worker terminates real computation and a new worker can immediately run', async () => {
  const controller = new AbortController();
  const script = `const rl=require('readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({event:'progress',id:m.id}));if(m.method==='fast')console.log(JSON.stringify({id:m.id,result:42}));else setInterval(()=>{},1000);});`;
  let started; const progress = new Promise(resolve => { started = resolve; });
  const worker = new JobWorker(process.execPath, ['-e', script], controller.signal, started);
  const result = worker.call('slow', {});
  await progress; controller.abort();
  await assert.rejects(result, /已取消/); await worker.dispose();
  assert.equal(worker.closed, true); assert.equal(worker.pending.size, 0);
  const next = new JobWorker(process.execPath, ['-e', script], new AbortController().signal, () => {});
  try { assert.equal(await next.call('fast', {}), 42); } finally { await next.dispose(); }
});

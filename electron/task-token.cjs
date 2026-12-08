// The renderer mints a task id and expects to see that exact id on every
// progress frame and to pass it back to cancelTask. The id travels inside the
// TaskOptions argument, but that argument is not always in the same position:
// `importFile(task, source)` and `importUrl(task, payload)` declare it first
// (src/types.ts), while every other background method declares it last.
//
// Reading the wrong slot does not fail loudly. tasks.run() falls back to a fresh
// random id, so the job runs normally while the renderer drops every progress
// frame it receives (ids never match) and cancelTask() resolves to false without
// aborting anything. The UI then sits on "正在停止任务" until the job finishes on
// its own. Keep this list in sync with tests/task-token.test.cjs.
const TASK_OPTIONS_FIRST = new Set(['importFile', 'importUrl']);

// Returns the caller's task id and leaves `args` in the shape the handler
// expects: the trailing options argument is consumed (handlers below do not
// declare it), while a leading one must stay because importFile reads it.
function takeTaskId(method, args) {
  if (TASK_OPTIONS_FIRST.has(method)) {
    const head = args[0];
    return typeof head?.taskId === 'string' ? head.taskId : undefined;
  }
  const last = args[args.length - 1];
  return typeof last?.taskId === 'string' ? args.pop().taskId : undefined;
}

module.exports = { TASK_OPTIONS_FIRST, takeTaskId };

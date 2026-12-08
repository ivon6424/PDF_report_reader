const { AsyncLocalStorage } = require('node:async_hooks');

const cancelled = () => new Error('任务已取消，已有文档和历史版本已保留。');

// One expensive job at a time, without locking navigation or unrelated documents.
class Tasks {
  constructor() { this.context = new AsyncLocalStorage(); this.active = null; }
  current() { return this.context.getStore(); }
  check() { if (this.current()?.controller.signal.aborted) throw cancelled(); }
  async run(token, documentId, action) {
    if (this.active) throw new Error('已有后台任务，请先完成或取消该任务。');
    const job = { token, documentId, controller: new AbortController(), committing: false };
    this.active = job;
    try {
      return await this.context.run(job, async () => { this.check(); return action(); });
    } catch (error) {
      if (error.cleanupFailure) throw error;
      if (job.controller.signal.aborted) throw cancelled();
      throw error;
    } finally {
      await job.worker?.dispose();
      if (this.active === job) this.active = null;
    }
  }
  cancel(token) {
    const job = this.active;
    if (!job || job.token !== token || job.committing || job.published) return false;
    job.controller.abort();
    return true;
  }
  async commit(action) {
    this.check();
    const job = this.current();
    if (job) job.committing = true;
    try { const value = await action(); if (job) job.published = true; return value; }
    finally { if (job) job.committing = false; }
  }
  assertWritable(id) {
    if (this.active?.documentId === id && this.current() !== this.active)
      throw new Error('这份文档正在后台处理，请完成或取消后再修改；可以阅读或操作其他文档。');
  }
}
module.exports = { Tasks, cancelled };

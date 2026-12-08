const { spawn } = require('node:child_process');
const readline = require('node:readline');

// A job owns its worker, so cancellation never kills a document opened elsewhere.
class JobWorker {
  constructor(exe, args, signal, progress) {
    this.sequence = 0; this.pending = new Map(); this.signal = signal;
    this.child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let stderr = '';
    this.child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    this.exited = new Promise(resolve => {
      const finish = error => {
        this.closed = true;
        for (const item of this.pending.values()) item.reject(new Error(signal.aborted ? '任务已取消。' : error?.message || `文档处理进程退出。${stderr.slice(-600)}`));
        this.pending.clear(); resolve();
      };
      this.child.once('error', finish); this.child.once('exit', () => finish());
    });
    this.child.stdin.on('error', () => {});
    readline.createInterface({ input: this.child.stdout }).on('line', line => {
      let value; try { value = JSON.parse(line); } catch { return; }
      if (signal.aborted) return;
      if (value.event === 'progress') { progress(value); return; }
      const item = this.pending.get(value.id);
      if (!item) return;
      this.pending.delete(value.id);
      value.error ? item.reject(new Error(value.error)) : item.resolve(value.result);
    });
    this.abort = () => this.child.kill();
    signal.addEventListener('abort', this.abort, { once: true });
    if (signal.aborted) this.abort();
  }
  call(method, args) {
    this.signal.throwIfAborted();
    if (this.closed) return Promise.reject(new Error('文档处理进程已退出。'));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ id, method, args }) + '\n', error => {
        if (error) { this.pending.delete(id); reject(error); }
      });
    });
  }
  async dispose() {
    this.signal.removeEventListener('abort', this.abort);
    if (!this.closed) this.child.kill();
    await this.exited;
  }
}
module.exports = { JobWorker };

// A fresh worker isolates each coding task from server secrets, editor settings and the repo.
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const WORKER = '--dispatch-build-worker';
const PREFIX = 'dispatch-build-';

export async function runBuildSdk({ apiKey, model, task, timeoutMs }) {
  const root = resolve(tmpdir());
  const cwd = await mkdtemp(join(root, PREFIX));
  try {
    return await new Promise((resolveResult) => {
      const worker = fork(new URL(import.meta.url), [WORKER], {
        cwd, windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: {
          HOME: cwd, USERPROFILE: cwd, LOCALAPPDATA: cwd, APPDATA: cwd,
          TMPDIR: cwd, TEMP: cwd, TMP: cwd,
          ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}),
        },
      });
      // send() supports cancellation. Also stop a hung import, create() or dispose().
      let reply;
      const timer = setTimeout(() => {
        reply = { error: 'timeout' };
        worker.kill();
      }, timeoutMs + 1000);
      worker.on('error', () => { reply = { error: 'failed' }; });
      worker.on('message', (message) => { reply ??= message; });
      worker.once('close', () => {
        clearTimeout(timer);
        resolveResult(reply || { error: 'failed' });
      });
      worker.send({ apiKey, model, task, deadline: Date.now() + timeoutMs });
    });
  } finally {
    if (dirname(resolve(cwd)) === root && basename(cwd).startsWith(PREFIX)) {
      await rm(cwd, { force: true, recursive: true, maxRetries: 3 });
    }
  }
}

async function codingTask({ apiKey, model, task, deadline }) {
  const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  let agent;
  try {
    const { Agent, JsonlLocalAgentStore } = await import('@cursor/sdk');
    signal.throwIfAborted();
    const cwd = process.cwd();
    agent = await Agent.create({
      apiKey, model: { id: model }, tools: [],
      local: { cwd, settingSources: [], store: new JsonlLocalAgentStore(join(cwd, 'store')) },
    });
    signal.throwIfAborted();
    const run = await agent.send(task, { signal });
    const result = await run.wait();
    if (result.status !== 'finished') return { error: 'failed' };
    if (typeof result.result !== 'string' || result.result.length > 32000) return { error: 'invalid' };
    return { text: result.result, usage: result.usage };
  } catch (error) {
    if (signal.aborted) return { error: 'timeout' };
    return { error: error?.code === 'ERR_MODULE_NOT_FOUND' ? 'missing' : 'failed' };
  } finally {
    if (agent) await agent[Symbol.asyncDispose]();
  }
}

if (process.send && process.argv[2] === WORKER) {
  process.once('message', async (request) => {
    const reply = await codingTask(request).catch(() => ({ error: 'failed' }));
    process.send(reply, () => process.exit(0));
  });
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTROL_PLANE_TIMEOUT_MS, TIMEOUT_EXIT_CODE, execFileExec } from './exec.js';

test('execFileExec without a bound runs the child to exit', async () => {
  const exec = execFileExec(process.execPath);
  const r = await exec(['-e', 'console.log("hi")'], {});
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'hi\n');
});

test('execFileExec passes a non-zero exit through', async () => {
  const exec = execFileExec(process.execPath);
  const r = await exec(['-e', 'process.exit(3)'], {});
  assert.equal(r.code, 3);
});

test('execFileExec reports a missing binary as 127', async () => {
  const exec = execFileExec('definitely-not-a-charter-binary');
  const r = await exec([], {});
  assert.equal(r.code, 127);
});

test('execFileExec with timeoutMs kills a wedged child and resolves non-zero', async () => {
  const exec = execFileExec(process.execPath);
  const start = Date.now();
  const r = await exec(['-e', 'setTimeout(() => {}, 30_000)'], {}, { timeoutMs: 50 });
  const elapsed = Date.now() - start;
  assert.equal(r.code, TIMEOUT_EXIT_CODE);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /timed out after 50ms/);
  // The call returned long before the child's 30 s sleep would have ended.
  assert.ok(elapsed < 5_000, `took ${elapsed}ms`);
});

test('execFileExec with timeoutMs still lets a fast child finish', async () => {
  const exec = execFileExec(process.execPath);
  const r = await exec(['-e', 'console.log("done")'], {}, { timeoutMs: 5_000 });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'done\n');
});

test('the control-plane bound is 30 s', () => {
  assert.equal(CONTROL_PLANE_TIMEOUT_MS, 30_000);
});

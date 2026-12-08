import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Exec, ExecOpts } from '../exec.js';
import { CONTROL_PLANE_TIMEOUT_MS } from '../exec.js';
import { dockerRunner } from './runner.js';
import { attachDisk, createDisk, detachDisk, ensureVolume, removeVolume } from './homes.js';

type Call = { args: string[]; opts?: ExecOpts };

function recording(reply: (args: string[]) => { code: number; stdout?: string; stderr?: string } = () => ({ code: 0 })) {
  const calls: Call[] = [];
  const exec: Exec = async (args, _env, opts) => {
    calls.push({ args, opts });
    const r = reply(args);
    return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  return { exec, calls };
}

const BOUND = { timeoutMs: CONTROL_PLANE_TIMEOUT_MS };
const JOB = { image: 'charter-job-fetch', args: { URLS: 'https://example.com' } };

test('control-plane docker calls are bounded, docker wait is not', async () => {
  const { exec, calls } = recording((args) => ({
    code: 0,
    stdout: args[0] === 'wait' ? '0\n' : args[0] === 'inspect' ? 'false\n' : '',
  }));
  const r = dockerRunner({ exec, outRoot: await mkdtemp(join(tmpdir(), 'charter-timeout-')), allow: ['charter-job-fetch'] });

  await r.create('l1', JOB);
  assert.deepEqual(calls[0]!.opts, BOUND, 'docker create is bounded');

  await r.start('l1');
  assert.deepEqual(calls[1]!.opts, BOUND, 'docker start is bounded');

  await r.stop('l1');
  assert.deepEqual(calls[2]!.opts, BOUND, 'docker rm -f is bounded');

  assert.equal(await r.alive('l1'), false);
  assert.deepEqual(calls[3]!.opts, BOUND, 'docker inspect is bounded');
});

test('docker wait stays unbounded so a long job is never killed by the host', async () => {
  const { exec, calls } = recording((args) => ({ code: 0, stdout: args[0] === 'wait' ? '7\n' : '' }));
  const r = dockerRunner({ exec, outRoot: await mkdtemp(join(tmpdir(), 'charter-timeout-')), allow: ['charter-job-fetch'] });
  assert.equal(await r.exited('l1'), 7);
  assert.equal(calls[0]!.args[0], 'wait');
  assert.equal(calls[0]!.opts, undefined, 'docker wait has no bound');
});

test('alive passes the bound to docker inspect', async () => {
  const { exec, calls } = recording(() => ({ code: 0, stdout: 'true\n' }));
  const r = dockerRunner({ exec, outRoot: await mkdtemp(join(tmpdir(), 'charter-timeout-')), allow: ['charter-job-fetch'] });
  assert.equal(await r.alive('l1'), true);
  assert.deepEqual(calls[0]!.opts, BOUND, 'docker inspect is bounded');
});

test('createDisk bounds truncate but leaves mkfs unbounded', async () => {
  const { exec: truncate, calls: tCalls } = recording();
  const { exec: mkfs, calls: mCalls } = recording();
  const dir = await mkdtemp(join(tmpdir(), 'charter-disk-'));
  await createDisk({ truncate, mkfs }, join(dir, 'disk.img'), 2);
  assert.deepEqual(tCalls[0]!.opts, BOUND, 'truncate is bounded');
  assert.equal(mCalls[0]!.opts, undefined, 'mkfs has no bound');
});

test('losetup attach/detach and docker volume calls are bounded', async () => {
  const { exec: losetup, calls: lCalls } = recording(() => ({ code: 0, stdout: '/dev/loop3: [0073]:123 (/h/disk.img)\n' }));
  assert.equal(await attachDisk(losetup, '/h/disk.img'), '/dev/loop3');
  assert.ok(lCalls.every((c) => c.opts?.timeoutMs === CONTROL_PLANE_TIMEOUT_MS), 'losetup -j is bounded');

  const { exec: detach, calls: dCalls } = recording();
  await detachDisk(detach, '/dev/loop3');
  assert.deepEqual(dCalls[0]!.opts, BOUND, 'losetup -d is bounded');

  const { exec: docker, calls: vCalls } = recording(() => ({ code: 0, stdout: '/dev/loop3\n' }));
  await ensureVolume(docker, 'charter-home-0123456789abcdef', '/dev/loop3');
  assert.ok(vCalls.length >= 1 && vCalls.every((c) => c.opts?.timeoutMs === CONTROL_PLANE_TIMEOUT_MS), 'volume inspect is bounded');
  await removeVolume(docker, 'charter-home-0123456789abcdef');
  assert.deepEqual(vCalls[vCalls.length - 1]!.opts, BOUND, 'volume rm is bounded');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLibrary } from '../lib/library.mjs';
import { createPresets } from '../lib/presets.mjs';
import { loadEnv, saveEnvValue } from '../lib/env.mjs';

const tmp = () => fsp.mkdtemp(path.join(os.tmpdir(), 'cadence-test-'));

test('library: add, get, list newest first, remove', async () => {
  const dir = path.join(await tmp(), 'songs');
  const library = createLibrary(dir);
  assert.deepEqual(await library.list(), []);
  const first = await library.add(Buffer.from('a'), { title: 'One' });
  const second = await library.add(Buffer.from('b'), { title: 'Two' }, 'flac');
  assert.match(first.url, /\.mp3$/);
  assert.match(second.url, /\.flac$/);
  assert.ok(fs.existsSync(library.audioPath(second.id, 'flac')));
  assert.equal((await library.get(first.id)).title, 'One');
  assert.equal(await library.get('not-an-id'), null);
  assert.equal(await library.get('00000000-0000-0000-0000-000000000000'), null);
  await fsp.writeFile(path.join(dir, 'broken.json'), '{nope');
  const listed = await library.list();
  assert.equal(listed.length, 2);
  assert.ok(listed[0].createdAt >= listed[1].createdAt);
  await library.remove(second.id);
  assert.ok(!fs.existsSync(library.audioPath(second.id, 'flac')));
  assert.equal((await library.list()).length, 1);
  await assert.rejects(() => library.remove('../evil'), /Invalid/);
});

test('presets: add, replace by name, remove, survive a corrupt file', async () => {
  const file = path.join(await tmp(), 'presets.json');
  const presets = createPresets(file);
  assert.deepEqual(await presets.list(), []);
  await presets.add({ name: 'Lo-fi', style: 'lo-fi, mellow' });
  const replaced = await presets.add({ name: 'lo-fi', style: 'lo-fi, tape hiss' });
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].style, 'lo-fi, tape hiss');
  const two = await presets.add({ name: 'Rock', style: 'rock' });
  assert.equal(two.length, 2);
  assert.deepEqual((await presets.remove(two[0].id)).map((p) => p.name), ['Rock']);
  await fsp.writeFile(file, 'not json');
  assert.deepEqual(await presets.list(), []);
});

test('presets: capped at 50', async () => {
  const file = path.join(await tmp(), 'presets.json');
  await fsp.writeFile(file, JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ id: String(i), name: `n${i}`, style: 's' }))));
  await assert.rejects(() => createPresets(file).add({ name: 'extra', style: 's' }), /up to 50/);
});

test('env: save, load and clear a value', async () => {
  const file = path.join(await tmp(), '.env');
  const saved = process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  try {
    assert.equal(loadEnv(file).ELEVENLABS_API_KEY, '');
    await saveEnvValue(file, 'ELEVENLABS_API_KEY', 'abc123');
    await saveEnvValue(file, 'CADENCE_ENGINE_DIR', 'C:/x');
    const loaded = loadEnv(file);
    assert.equal(loaded.ELEVENLABS_API_KEY, 'abc123');
    assert.equal(loaded.CADENCE_ENGINE_DIR, 'C:/x');
    assert.equal(loaded.ELEVENLABS_MUSIC_MODEL, 'music_v2_5');
    await saveEnvValue(file, 'ELEVENLABS_API_KEY', '');
    assert.equal(loadEnv(file).ELEVENLABS_API_KEY, '');
  } finally {
    if (saved !== undefined) process.env.ELEVENLABS_API_KEY = saved;
  }
});

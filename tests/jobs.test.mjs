import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateRequest, validateDraft } from '../lib/validate.mjs';
import { runLocalJob, runStemJob, draftSong, QUALITY_MODEL } from '../lib/local.mjs';
import { runCloudJob } from '../lib/cloud.mjs';
import { createLibrary } from '../lib/library.mjs';

const tmpLibrary = async () => createLibrary(path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'cadence-job-')), 'songs'));

// A stand-in engine: each task reports "running" once, then finishes with `outcome(payload)`.
function fakeEngine(outcome) {
  const calls = [];
  const polls = new Map();
  let nextId = 0;
  return {
    calls,
    start: async () => {},
    healthy: async () => true,
    status: async () => ({ state: 'ready' }),
    fetchAudio: async (file) => Buffer.from(`audio:${file}`),
    request: async (pathname, body, timeout, upload) => {
      calls.push({ pathname, body, upload });
      if (pathname === '/release_task') {
        const id = `task-${nextId += 1}`;
        polls.set(id, { count: 0, payload: body });
        return { task_id: id };
      }
      if (pathname === '/query_result') {
        const task = polls.get(body.task_id_list[0]);
        task.count += 1;
        if (task.count === 1) return [{ status: 0, progress_text: 'Working', result: JSON.stringify([{ progress: 0.5 }]) }];
        return [outcome(task.payload)];
      }
      if (pathname === '/v1/create_sample') return outcome(body);
      throw new Error(`unexpected ${pathname}`);
    },
  };
}

const done = (payload) => ({
  status: 1,
  result: JSON.stringify(Array.from({ length: payload.batch_size }, (_, i) => ({
    file: `/v1/audio?path=${i}`, lyrics: 'Sung words', prompt: 'final style', dit_model: payload.model,
    metas: { bpm: 90, keyscale: 'C major', duration: 61 },
  }))),
});

test('local job: three takes run as two batches and are saved as one group', async () => {
  const library = await tmpLibrary();
  const engine = fakeEngine(done);
  const updates = [];
  const request = validateRequest({ mode: 'lyrics', style: 'pop', lyrics: 'Hello world again', variations: 3 });
  const songs = await runLocalJob({ request, engine, library, update: (u) => updates.push(u), groupId: 'g1' });
  assert.deepEqual(engine.calls.filter((c) => c.pathname === '/release_task').map((c) => c.body.batch_size), [2, 1]);
  assert.deepEqual(songs.map((s) => [s.title, s.take, s.group]), [
    ['Hello world again (take 1)', 1, 'g1'], ['Hello world again (take 2)', 2, 'g1'], ['Hello world again (take 3)', 3, 'g1'],
  ]);
  assert.equal(songs[0].bpm, 90);
  assert.equal((await library.list()).length, 3);
  assert.ok(updates.some((u) => u.progress > 0.5 && u.progress < 1), 'second batch advances the bar past halfway');
});

test('local job: a single take has no group; engine failure surfaces a short message', async () => {
  const library = await tmpLibrary();
  const request = validateRequest({ mode: 'idea', idea: 'a song about rain' });
  const [song] = await runLocalJob({ request, engine: fakeEngine(done), library, update: () => {}, groupId: 'g' });
  assert.equal(song.title, 'Rain');
  assert.equal(song.group, undefined);
  assert.equal(song.lyrics, 'Sung words');

  const failing = fakeEngine(() => ({ status: 2, result: JSON.stringify([{ error: 'Out of memory\nTraceback: long' }]) }));
  await assert.rejects(() => runLocalJob({ request, engine: failing, library, update: () => {} }), (err) => {
    assert.match(err.userMessage, /^Out of memory \(details in engine\.log\)$/);
    return true;
  });
  const empty = fakeEngine(() => ({ status: 1, result: JSON.stringify([{ file: '' }]) }));
  await assert.rejects(() => runLocalJob({ request, engine: empty, library, update: () => {} }), /without producing audio/);
});

test('stem job uploads the source audio and saves a labelled part', async () => {
  const library = await tmpLibrary();
  const engine = fakeEngine(done);
  const song = { id: 'abc', title: 'First Light', style: 'pop', lyrics: 'la', instrumental: false, bpm: 100, key: 'G major', duration: 60 };
  const [stem] = await runStemJob({ song, track: 'keyboard', audioPath: 'C:/songs/abc.flac', engine, library, update: () => {} });
  const release = engine.calls.find((c) => c.pathname === '/release_task');
  assert.deepEqual(release.upload, { field: 'src_audio', path: 'C:/songs/abc.flac' });
  assert.equal(release.body.model, QUALITY_MODEL);
  assert.equal(stem.title, 'First Light (keys only)');
  assert.equal(stem.stemOf, 'abc');
  assert.equal(stem.instrumental, true);
  assert.equal(stem.lyrics, '');
});

test('draft returns trimmed lyrics and style, and rejects an empty draft', async () => {
  const request = validateDraft({ idea: 'a song about a stubborn old truck' });
  const draft = await draftSong({ request, engine: fakeEngine(() => ({ caption: ' Gritty blues. ', lyrics: ' [Verse]\nHey ', duration: 185, bpm: 80, keyscale: 'E minor' })) });
  assert.deepEqual(draft, { title: 'A stubborn old truck', style: 'Gritty blues.', lyrics: '[Verse]\nHey', duration: 185, bpm: 80, key: 'E minor' });
  await assert.rejects(() => draftSong({ request, engine: fakeEngine(() => ({ caption: 'x', lyrics: '' })) }), /empty draft/);
});

test('local job waits for the engine and gives up if it stops', async () => {
  const engine = { ...fakeEngine(done), healthy: async () => false, status: async () => ({ state: 'stopped', detail: 'The engine stopped.' }) };
  const request = validateRequest({ mode: 'idea', idea: 'x' });
  const library = await tmpLibrary();
  await assert.rejects(() => runLocalJob({ request, engine, library, update: () => {} }), /engine stopped/);
});

test('cloud job saves the returned audio and explains failures', async (t) => {
  const library = await tmpLibrary();
  const request = validateRequest({ mode: 'idea', engine: 'cloud', idea: 'calm piano', duration: 30 });
  const respond = (status, body) => t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /api\.elevenlabs\.io\/v1\/music/);
    assert.equal(options.headers['xi-api-key'], 'key');
    return new Response(body, { status });
  });

  respond(200, Buffer.from('mp3-bytes'));
  const [song] = await runCloudJob({ request, apiKey: 'key', model: 'music_v2_5', library, update: () => {} });
  assert.equal(song.engine, 'cloud');
  assert.match(song.url, /\.mp3$/);
  t.mock.restoreAll();

  const cases = [
    [401, '{}', /rejected the API key/],
    [403, JSON.stringify({ detail: { message: 'upgrade' } }), /paid plan.*upgrade/],
    [400, JSON.stringify({ detail: { data: { prompt_suggestion: 'a calm tune' } } }), /Try: "a calm tune"/],
    [422, JSON.stringify({ detail: [{ msg: 'too long' }] }), /error 422: too long/],
    [500, 'not json', /error 500$/],
  ];
  for (const [status, body, expected] of cases) {
    respond(status, body);
    await assert.rejects(() => runCloudJob({ request, apiKey: 'key', model: 'm', library, update: () => {} }), (err) => {
      assert.match(err.userMessage, expected);
      return true;
    });
    t.mock.restoreAll();
  }
  respond(200, Buffer.alloc(0));
  await assert.rejects(() => runCloudJob({ request, apiKey: 'key', model: 'm', library, update: () => {} }), /empty file/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest } from '../lib/validate.mjs';
import { buildLocalPayload, buildStemPayload, batchSizes, fitStyle, FAST_MODEL, QUALITY_MODEL } from '../lib/local.mjs';
import { buildCloudBody } from '../lib/cloud.mjs';

test('takes are split into batches of at most two', () => {
  assert.deepEqual(batchSizes(1), [1]);
  assert.deepEqual(batchSizes(2), [2]);
  assert.deepEqual(batchSizes(3), [2, 1]);
  assert.deepEqual(batchSizes(4), [2, 2]);
});

test('idea payload states the language and names the fast model', () => {
  const payload = buildLocalPayload(validateRequest({ mode: 'idea', idea: 'a sea shanty', duration: 60 }));
  assert.equal(payload.sample_query, 'a sea shanty, sung in English');
  assert.equal(payload.model, FAST_MODEL);
  assert.equal(payload.inference_steps, 8);
  assert.equal(payload.audio_format, 'flac');
  const instrumental = buildLocalPayload(validateRequest({ mode: 'idea', idea: 'a sea shanty', instrumental: true }));
  assert.match(instrumental.sample_query, /instrumental, no vocals$/);
});

test('lyrics payload carries style, lyrics, tempo, key and batch size', () => {
  const request = validateRequest({ mode: 'lyrics', style: 'pop', lyrics: 'la la', bpm: 96, key: 'A minor', duration: 90, variations: 3 });
  const payload = buildLocalPayload(request, 2);
  assert.deepEqual(
    { prompt: payload.prompt, lyrics: payload.lyrics, bpm: payload.bpm, key: payload.key_scale, duration: payload.audio_duration, batch: payload.batch_size },
    { prompt: 'pop', lyrics: 'la la', bpm: 96, key: 'A minor', duration: 90, batch: 2 },
  );
  assert.equal(buildLocalPayload(request).batch_size, 3);
  const plain = buildLocalPayload(validateRequest({ mode: 'lyrics', style: 'pop', instrumental: true }));
  assert.equal(plain.lyrics, '[Instrumental]');
  assert.ok(!('bpm' in plain) && !('key_scale' in plain) && !('audio_duration' in plain));
});

test('quality mode switches model and settings', () => {
  const payload = buildLocalPayload(validateRequest({ mode: 'lyrics', style: 'pop', lyrics: 'la', quality: true }));
  assert.equal(payload.model, QUALITY_MODEL);
  assert.equal(payload.inference_steps, 50);
  assert.equal(payload.use_adg, true);
});

test('stem payload asks the base model to extract one track', () => {
  const payload = buildStemPayload({ style: 'rock', lyrics: 'hey', instrumental: false }, 'drums');
  assert.equal(payload.task_type, 'extract');
  assert.equal(payload.track_name, 'drums');
  assert.equal(payload.instruction, 'Extract the drums track from the audio:');
  assert.equal(payload.model, QUALITY_MODEL);
  assert.equal(payload.thinking, false);
  assert.equal(buildStemPayload({ instrumental: true }, 'bass').lyrics, '[Instrumental]');
});

test('fitStyle trims at a sentence, else a word', () => {
  assert.equal(fitStyle('short'), 'short');
  assert.equal(fitStyle(null), '');
  assert.equal(fitStyle('One two three. Four five six seven eight.', 20), 'One two three.');
  assert.equal(fitStyle('alpha beta gamma delta epsilon', 18), 'alpha beta gamma');
});

test('cloud body builds one prompt with language, tempo, key and lyrics', () => {
  const body = buildCloudBody(validateRequest({ mode: 'lyrics', engine: 'cloud', style: 'pop', lyrics: 'Hola', language: 'es', bpm: 120, key: 'C major', duration: 60 }), 'music_v2_5');
  assert.equal(body.model_id, 'music_v2_5');
  assert.equal(body.music_length_ms, 60000);
  assert.match(body.prompt, /^pop\n\nVocals sung in Spanish\.\n\nTempo: 120 BPM\.\n\nKey: C major\.\n\nUse exactly these lyrics:\nHola$/);
  const idea = buildCloudBody(validateRequest({ mode: 'idea', engine: 'cloud', idea: 'calm piano', instrumental: true }), 'm');
  assert.deepEqual(idea, { prompt: 'calm piano', model_id: 'm', force_instrumental: true });
});

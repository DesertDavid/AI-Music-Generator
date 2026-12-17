import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest, validateDraft, validatePreset, validateStem, deriveTitle, HttpError, KEYS } from '../lib/validate.mjs';

const lyricsRequest = (extra = {}) => ({ mode: 'lyrics', style: 'pop', lyrics: '[Verse]\nHello there', ...extra });

test('idea mode needs an idea', () => {
  assert.throws(() => validateRequest({ mode: 'idea', idea: '  ' }), HttpError);
  assert.equal(validateRequest({ mode: 'idea', idea: ' a song ' }).idea, 'a song');
});

test('lyrics mode needs lyrics (unless instrumental) and a style', () => {
  assert.throws(() => validateRequest({ mode: 'lyrics', style: 'pop' }), /lyrics/i);
  assert.throws(() => validateRequest({ mode: 'lyrics', lyrics: 'la' }), /style/i);
  assert.equal(validateRequest({ mode: 'lyrics', style: 'pop', instrumental: true }).instrumental, true);
});

test('rejects bad input shapes and over-long text', () => {
  assert.throws(() => validateRequest(null), HttpError);
  assert.throws(() => validateRequest([]), HttpError);
  assert.throws(() => validateRequest({ mode: 'idea', idea: 5 }), /must be text/);
  assert.throws(() => validateRequest({ mode: 'idea', idea: 'x'.repeat(601) }), /too long/);
});

test('duration is bounded and optional', () => {
  assert.equal(validateRequest(lyricsRequest({ duration: 'auto' })).duration, null);
  assert.equal(validateRequest(lyricsRequest({ duration: '120' })).duration, 120);
  assert.throws(() => validateRequest(lyricsRequest({ duration: 9999 })), /Length/);
  assert.throws(() => validateRequest(lyricsRequest({ duration: 'abc' })), /Length/);
});

test('takes: 1-4 locally, always 1 in the cloud', () => {
  assert.equal(validateRequest(lyricsRequest({ variations: 4 })).variations, 4);
  assert.equal(validateRequest(lyricsRequest({ variations: 9 })).variations, 1);
  assert.equal(validateRequest(lyricsRequest({ variations: 3, engine: 'cloud' })).variations, 1);
});

test('tempo and key apply only to lyrics mode and are validated', () => {
  const ok = validateRequest(lyricsRequest({ bpm: 100, key: 'G major' }));
  assert.equal(ok.bpm, 100);
  assert.equal(ok.key, 'G major');
  assert.equal(validateRequest(lyricsRequest({ bpm: '', key: 'H major' })).bpm, null);
  assert.equal(validateRequest(lyricsRequest({ key: 'H major' })).key, '');
  assert.throws(() => validateRequest(lyricsRequest({ bpm: 10 })), /Tempo/);
  assert.throws(() => validateRequest(lyricsRequest({ bpm: 99.5 })), /Tempo/);
  assert.equal(validateRequest({ mode: 'idea', idea: 'x', bpm: 100, key: 'G major' }).bpm, null);
  assert.equal(KEYS.length, 24);
});

test('quality mode is local only', () => {
  assert.equal(validateRequest(lyricsRequest({ quality: true })).quality, true);
  assert.equal(validateRequest(lyricsRequest({ quality: true, engine: 'cloud' })).quality, false);
});

test('unknown language falls back to English; result is frozen', () => {
  const request = validateRequest(lyricsRequest({ language: 'xx' }));
  assert.equal(request.language, 'en');
  assert.ok(Object.isFrozen(request));
});

test('draft, preset and stem validation', () => {
  assert.equal(validateDraft({ idea: 'a song', language: 'es' }).language, 'es');
  assert.throws(() => validateDraft({ idea: '' }), HttpError);
  assert.throws(() => validateDraft(null), HttpError);
  assert.deepEqual({ ...validatePreset({ name: ' Mine ', style: ' lo-fi ' }) }, { name: 'Mine', style: 'lo-fi' });
  assert.throws(() => validatePreset({ name: '', style: 'x' }), /name/);
  assert.throws(() => validatePreset({ name: 'x', style: '' }), /style/);
  assert.throws(() => validatePreset('x'), HttpError);
  assert.equal(validateStem({ track: 'vocals' }), 'vocals');
  assert.throws(() => validateStem({ track: 'kazoo' }), HttpError);
  assert.throws(() => validateStem({ track: 'constructor' }), HttpError);
});

test('titles: explicit, from the idea, from the first real lyric line', () => {
  assert.equal(deriveTitle({ title: 'Mine' }), 'Mine');
  assert.equal(deriveTitle(validateRequest({ mode: 'idea', idea: 'A gritty blues-rock song about a stubborn old truck' })), 'A stubborn old truck');
  assert.equal(deriveTitle(validateRequest({ mode: 'idea', idea: 'lofi beats' })), 'Lofi beats');
  assert.equal(deriveTitle(validateRequest(lyricsRequest({ lyrics: 'Verse 1\n[Chorus]\nWalking down the road tonight with you my friend' }))), 'Walking down the road tonight');
  assert.equal(deriveTitle(validateRequest({ mode: 'lyrics', style: 'pop', instrumental: true })), 'Pop');
  assert.equal(deriveTitle({ mode: 'idea', idea: '!!!', title: '' }), 'Untitled song');
});

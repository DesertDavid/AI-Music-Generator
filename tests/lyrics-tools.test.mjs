import test from 'node:test';
import assert from 'node:assert/strict';
import { STRUCTURES, buildSkeleton, countSyllables, lineSyllables, checkLyrics } from '../public/lyrics-tools.js';

test('syllable counts for common words', () => {
  const expected = { cat: 1, the: 1, morning: 2, table: 2, love: 1, fire: 1, beautiful: 3, walked: 1, wanted: 2, coffee: 2, remember: 3, '': 0, '123': 0, 'café': 2 };
  for (const [word, count] of Object.entries(expected)) assert.equal(countSyllables(word), count, word);
});

test('line syllables ignore backing vocals in parentheses', () => {
  assert.equal(lineSyllables('Morning spills across the kitchen floor'), 9);
  assert.equal(lineSyllables('Hold on (hold on, hold on)'), 2);
});

test('skeletons use bracketed section tags', () => {
  assert.equal(buildSkeleton('Short song'), '[Verse]\n\n[Chorus]\n\n[Verse]\n\n[Chorus]\n');
  assert.equal(buildSkeleton('nope'), '');
  assert.ok(Object.keys(STRUCTURES).length >= 4);
});

test('even lyrics raise no issues', () => {
  const text = '[Verse]\nMorning spills across the kitchen floor\nCoffee steam and an open door\nEvery quiet street is waking slow\nI have got somewhere new to go';
  assert.deepEqual(checkLyrics(text), []);
  assert.deepEqual(checkLyrics(''), []);
  assert.deepEqual(checkLyrics('[Intro]\n\n[Outro]'), []);
});

test('flags a very long line with its line number', () => {
  const long = 'I was walking down the avenue remembering everything that we ever said to one another';
  const [issue] = checkLyrics(`[Verse]\nShort line here\n${long}`);
  assert.equal(issue.issue, 'long');
  assert.equal(issue.number, 3);
  assert.equal(issue.text, long);
});

test('flags lines far longer or shorter than their section, per section', () => {
  const text = [
    '[Verse]', 'Walking in the rain tonight', 'Thinking of your face again', 'Go', 'Waiting for the morning light',
    '[Chorus]', 'Oh', 'Oh', 'Oh',
    '[Bridge]', 'La la la', 'La la la', 'La la la', 'And then suddenly the room is spinning round',
  ].join('\n');
  const issues = checkLyrics(text);
  assert.deepEqual(issues.map((i) => [i.number, i.issue]), [[4, 'uneven'], [14, 'uneven']]);
  assert.match(issues[0].note, /only 1 syllable —/);
});

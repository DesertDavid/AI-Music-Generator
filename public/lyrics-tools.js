// Writing helpers: song skeletons and a singability check. Pure functions, no DOM.

export const STRUCTURES = {
  'Pop song': ['Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Bridge', 'Chorus'],
  'Short song': ['Verse', 'Chorus', 'Verse', 'Chorus'],
  Ballad: ['Intro', 'Verse 1', 'Verse 2', 'Chorus', 'Verse 3', 'Chorus', 'Outro'],
  'Rap track': ['Intro', 'Verse 1', 'Hook', 'Verse 2', 'Hook', 'Outro'],
  'Dance track': ['Intro', 'Verse', 'Build', 'Drop', 'Breakdown', 'Build', 'Drop', 'Outro'],
};

export function buildSkeleton(name) {
  const sections = STRUCTURES[name];
  return sections ? sections.map((section) => `[${section}]\n`).join('\n') : '';
}

const TAG_LINE = /^\s*\[.*\]\s*$/;
const LONG_LINE = 14; // beyond this the singer has to rush

// Rough count for Latin-alphabet languages: runs of vowels, minus a silent final "e".
export function countSyllables(word) {
  const lower = word.toLowerCase().replace(/[^\p{L}]/gu, '');
  const letters = lower.normalize('NFD').replace(/[^a-z]/g, '');
  if (!letters) return 0;
  if (letters.length <= 3) return 1;
  const silentE = lower.endsWith('e'); // an accented final vowel ("café") is always sung
  const trimmed = letters
    .replace(/(?<![aeiouy])e$/, (match, offset, whole) => (!silentE || /[^aeiouy]le$/.test(whole) ? match : ''))
    .replace(/(?<=[^aeiouytd])ed$/, 'd');
  const groups = trimmed.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 0);
}

export function lineSyllables(line) {
  // Parenthesised text is sung by backing vocals, on top of the line rather than within it.
  return line.replace(/\([^)]*\)/g, ' ').split(/\s+/).reduce((sum, word) => sum + countSyllables(word), 0);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Returns the lines most likely to be garbled: very long ones, and ones far off their section's norm.
export function checkLyrics(text) {
  const sections = [[]];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (TAG_LINE.test(raw)) sections.push([]);
    else if (raw.trim()) sections[sections.length - 1].push({ number: index + 1, text: raw.trim(), syllables: lineSyllables(raw) });
  });
  return sections.flatMap((lines) => {
    const sung = lines.filter((line) => line.syllables > 0);
    if (!sung.length) return [];
    const typical = median(sung.map((line) => line.syllables));
    return sung.flatMap((line) => {
      if (line.syllables > LONG_LINE) return [{ ...line, issue: 'long', note: `${line.syllables} syllables — long enough that it may be rushed` }];
      if (sung.length < 3) return [];
      if (line.syllables - typical >= 4 && line.syllables > typical * 1.5) return [{ ...line, issue: 'uneven', note: `${line.syllables} syllables — the lines around it have about ${Math.round(typical)}` }];
      if (typical - line.syllables >= 4 && line.syllables < typical * 0.5) return [{ ...line, issue: 'uneven', note: `only ${line.syllables} ${line.syllables === 1 ? 'syllable' : 'syllables'} — the lines around it have about ${Math.round(typical)}` }];
      return [];
    });
  });
}

// Validates a generation request from the browser and returns a clean, frozen copy.
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const LANGUAGES = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese',
  ja: 'Japanese', ko: 'Korean', zh: 'Chinese', hi: 'Hindi', ru: 'Russian', ar: 'Arabic',
};

const LIMITS = { idea: 600, style: 400, lyrics: 4000, title: 80 };
export const MAX_TAKES = 4;
const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const KEYS = NOTES.flatMap((note) => [`${note} major`, `${note} minor`]);
// Parts the engine can split out of a finished song: engine track name -> label.
export const STEMS = { vocals: 'vocals', drums: 'drums', bass: 'bass', guitar: 'guitar', keyboard: 'keys' };

function text(value, max, field) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be text`);
  const clean = value.replace(/\r\n/g, '\n').trim();
  if (clean.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters)`);
  return clean;
}

export function validateRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid request');
  const mode = body.mode === 'lyrics' ? 'lyrics' : 'idea';
  const engine = body.engine === 'cloud' ? 'cloud' : 'local';
  const idea = text(body.idea, LIMITS.idea, 'Idea');
  const style = text(body.style, LIMITS.style, 'Style');
  const lyrics = text(body.lyrics, LIMITS.lyrics, 'Lyrics');
  const title = text(body.title, LIMITS.title, 'Title');
  const instrumental = body.instrumental === true;
  const language = Object.hasOwn(LANGUAGES, body.language) ? body.language : 'en';

  let duration = null;
  if (body.duration !== null && body.duration !== undefined && body.duration !== 'auto') {
    duration = Number(body.duration);
    if (!Number.isFinite(duration) || duration < 20 || duration > 300) {
      throw new HttpError(400, 'Length must be between 20 seconds and 5 minutes');
    }
    duration = Math.round(duration);
  }
  const takes = Math.round(Number(body.variations));
  const variations = engine === 'local' && takes >= 1 && takes <= MAX_TAKES ? takes : 1;

  // Tempo and key only apply when the user writes the song themselves.
  let bpm = null;
  if (mode === 'lyrics' && body.bpm !== null && body.bpm !== undefined && body.bpm !== '') {
    bpm = Number(body.bpm);
    if (!Number.isInteger(bpm) || bpm < 40 || bpm > 220) throw new HttpError(400, 'Tempo must be a whole number between 40 and 220 BPM');
  }
  const key = mode === 'lyrics' && KEYS.includes(body.key) ? body.key : '';
  const quality = engine === 'local' && body.quality === true;

  if (mode === 'idea' && !idea) throw new HttpError(400, 'Describe the song you want first.');
  if (mode === 'lyrics' && !instrumental && !lyrics) throw new HttpError(400, 'Paste some lyrics, or switch on Instrumental.');
  if (mode === 'lyrics' && !style) throw new HttpError(400, 'Add a style, e.g. "indie pop, female vocal".');

  return Object.freeze({ mode, engine, idea, style, lyrics, title, instrumental, language, duration, variations, bpm, key, quality });
}

// A style the user saved for reuse.
export function validatePreset(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid request');
  const name = text(body.name, 40, 'Name');
  const style = text(body.style, LIMITS.style, 'Style');
  if (!name) throw new HttpError(400, 'Give the style a name.');
  if (!style) throw new HttpError(400, 'Write a style to save first.');
  return Object.freeze({ name, style });
}

export function validateStem(body) {
  if (!body || typeof body !== 'object' || !Object.hasOwn(STEMS, body.track)) throw new HttpError(400, 'Unknown part to split out');
  return body.track;
}

// A request to draft lyrics and a style from a one-line idea (no audio is made).
export function validateDraft(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid request');
  const idea = text(body.idea, LIMITS.idea, 'Idea');
  if (!idea) throw new HttpError(400, 'Describe the song you want first.');
  const language = Object.hasOwn(LANGUAGES, body.language) ? body.language : 'en';
  return Object.freeze({ mode: 'idea', idea, language, instrumental: body.instrumental === true, title: '' });
}

const TRAILING = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'with', 'in', 'on', 'for', 'to', 'at', 'about', 'my', 'your']);

// Section headers typed without brackets ("Verse 1", "Chorus:") are not titles.
const SECTION = /^\s*(intro|verse|pre-?chorus|chorus|hook|bridge|outro|refrain|interlude|solo)\b[\s\d:.-]*$/i;

// A readable title when the user did not give one.
export function deriveTitle(request, generatedLyrics = '') {
  if (request.title) return request.title;
  // "A blues song about a stubborn old truck" reads better as "A stubborn old truck".
  const idea = /\babout\s+(.+)/i.exec(request.idea)?.[1] || request.idea;
  const source = request.mode === 'idea'
    ? idea
    : (request.lyrics || generatedLyrics).split(/\r?\n/).find((l) => l.trim() && !/^\s*\[.*\]\s*$/.test(l) && !SECTION.test(l)) || request.style;
  const kept = source.replace(/[^\p{L}\p{N}\s'’-]/gu, ' ').trim().split(/\s+/).slice(0, 6);
  while (kept.length > 1 && TRAILING.has(kept[kept.length - 1].toLowerCase())) kept.pop();
  const words = kept.join(' ');
  return words ? words[0].toUpperCase() + words.slice(1) : 'Untitled song';
}

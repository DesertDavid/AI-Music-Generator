// Local engine: turn requests into ACE-Step tasks, follow them, and save the results.
import { deriveTitle, LANGUAGES, STEMS } from './validate.mjs';

const POLL_MS = 1500;
const READY_TIMEOUT_MS = 10 * 60 * 1000;
const DRAFT_TIMEOUT_MS = 6 * 60 * 1000;
const JOB_TIMEOUT_MS = 45 * 60 * 1000; // the first song also loads (or downloads) the models
const MAX_BATCH = 2; // what an 8 GB card can make at once
export const FAST_MODEL = 'acestep-v15-turbo';
export const QUALITY_MODEL = 'acestep-v15-base';
const QUALITY_SETTINGS = { inference_steps: 50, guidance_scale: 7.0, shift: 3.0, use_adg: true };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Split a number of takes into engine-sized batches, e.g. 3 -> [2, 1].
export function batchSizes(takes) {
  const full = Array.from({ length: Math.floor(takes / MAX_BATCH) }, () => MAX_BATCH);
  return takes % MAX_BATCH ? [...full, takes % MAX_BATCH] : full;
}

export function buildLocalPayload(request, batchSize = request.variations) {
  const base = {
    thinking: true,
    batch_size: batchSize,
    audio_format: 'flac', // lossless, and needs no ffmpeg install (mp3 export does)
    // Always name the model: the engine keeps whichever one the previous request loaded.
    model: request.quality ? QUALITY_MODEL : FAST_MODEL,
    ...(request.quality ? QUALITY_SETTINGS : { inference_steps: 8 }),
    vocal_language: request.language,
    ...(request.duration ? { audio_duration: request.duration } : {}),
  };
  if (request.mode === 'idea') {
    // The engine treats "en" as "no preference", so the language is also stated in the
    // description, where its planner reads it. In this mode the planner picks the song
    // length itself to fit the lyrics it writes; a requested length is ignored.
    const hint = request.instrumental ? 'instrumental, no vocals' : `sung in ${LANGUAGES[request.language]}`;
    return { ...base, sample_query: `${request.idea}, ${hint}` };
  }
  return {
    ...base,
    prompt: request.style,
    lyrics: request.instrumental ? '[Instrumental]' : request.lyrics,
    ...(request.bpm ? { bpm: request.bpm } : {}),
    ...(request.key ? { key_scale: request.key } : {}),
  };
}

export function buildStemPayload(song, track) {
  return {
    task_type: 'extract',
    track_name: track,
    instruction: `Extract the ${track} track from the audio:`,
    model: QUALITY_MODEL, // only the base model can split parts out
    ...QUALITY_SETTINGS,
    thinking: false,
    batch_size: 1,
    audio_format: 'flac',
    prompt: song.style || '',
    lyrics: song.instrumental ? '[Instrumental]' : (song.lyrics || ''),
  };
}

async function waitUntilReady(engine, update) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  await engine.start();
  while (!(await engine.healthy())) {
    const status = await engine.status();
    if (status.state === 'stopped') throw new Error(status.detail || 'The local engine stopped.');
    if (Date.now() > deadline) throw new Error('The local engine took too long to start.');
    update({ text: 'Starting the local engine…' });
    await sleep(POLL_MS);
  }
}

// Trim a long style description to the form's limit at a sentence (or word) boundary.
export function fitStyle(caption, max = 400) {
  const full = String(caption || '').trim();
  if (full.length <= max) return full;
  const cut = full.slice(0, max);
  const sentence = cut.lastIndexOf('. ');
  return sentence > max / 2 ? cut.slice(0, sentence + 1) : cut.slice(0, cut.lastIndexOf(' '));
}

// Ask the engine's planner to write lyrics and a style for an idea, without making audio.
export async function draftSong({ request, engine }) {
  await waitUntilReady(engine, () => {});
  const draft = await engine.request('/v1/create_sample', {
    query: request.idea, instrumental: request.instrumental, vocal_language: request.language,
  }, DRAFT_TIMEOUT_MS);
  const lyrics = request.instrumental ? '' : String(draft?.lyrics || '').trim();
  if (!request.instrumental && !lyrics) throw new Error('The engine returned an empty draft. Try again.');
  return {
    title: deriveTitle(request), style: fitStyle(draft?.caption), lyrics: lyrics.slice(0, 4000),
    duration: Number(draft?.duration) || null, bpm: draft?.bpm ?? null, key: draft?.keyscale || '',
  };
}

function friendlyStage(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, 140) : 'Composing…';
}

// Submit one task and poll it to the end. `span` maps its 0..1 progress into the job's bar.
async function followTask(engine, payload, update, span = { from: 0, to: 1 }, upload = null) {
  const scale = (p) => span.from + (span.to - span.from) * p;
  const { task_id: taskId } = await engine.request('/release_task', payload, 120000, upload);
  if (!taskId) throw new Error('The engine did not return a task id.');
  update({ text: 'Loading models…', progress: scale(0.02) });

  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const [record] = await engine.request('/query_result', { task_id_list: [taskId] });
    if (!record) continue;
    let items = [];
    try { items = JSON.parse(record.result || '[]'); } catch { items = []; }
    const first = items[0] || {};

    if (record.status === 0) {
      const progress = Math.max(0.02, Math.min(0.98, Number(first.progress) || 0));
      update({ progress: scale(progress), text: friendlyStage(record.progress_text || first.stage) });
      continue;
    }
    if (record.status === 2) {
      const full = String(first.error || record.progress_text || 'The engine could not generate this song.');
      console.error('[engine error]', full);
      const err = new Error(full);
      err.userMessage = `${full.split(/\r?\n/)[0].slice(0, 300)} (details in engine.log)`;
      throw err;
    }
    const files = items.filter((item) => item.file);
    if (!files.length) throw new Error('The engine finished without producing audio.');
    return files;
  }
  throw new Error('Generation timed out.');
}

export async function runLocalJob({ request, engine, library, update, groupId }) {
  await waitUntilReady(engine, update);
  const batches = batchSizes(request.variations);
  const songs = [];
  for (const [batchIndex, size] of batches.entries()) {
    const span = { from: batchIndex / batches.length, to: (batchIndex + 1) / batches.length };
    const files = await followTask(engine, buildLocalPayload(request, size), update, span);
    for (const item of files) {
      const audio = await engine.fetchAudio(item.file);
      const lyrics = request.instrumental ? '' : (item.lyrics || request.lyrics);
      const take = songs.length + 1;
      const title = deriveTitle(request, lyrics) + (request.variations > 1 ? ` (take ${take})` : '');
      songs.push(await library.add(audio, {
        title, engine: 'local', model: item.dit_model || (request.quality ? QUALITY_MODEL : FAST_MODEL),
        style: item.prompt || request.style || request.idea, lyrics,
        idea: request.idea, instrumental: request.instrumental, quality: request.quality,
        bpm: item.metas?.bpm ?? request.bpm, key: item.metas?.keyscale || request.key,
        duration: item.metas?.duration ?? request.duration,
        ...(request.variations > 1 ? { group: groupId, take } : {}),
      }, 'flac'));
    }
  }
  return songs;
}

// Split one part (vocals, drums…) out of a saved song into a new library entry.
export async function runStemJob({ song, track, audioPath, engine, library, update }) {
  await waitUntilReady(engine, update);
  const upload = { field: 'src_audio', path: audioPath };
  const [item] = await followTask(engine, buildStemPayload(song, track), update, undefined, upload);
  const audio = await engine.fetchAudio(item.file);
  const stem = await library.add(audio, {
    title: `${song.title} (${STEMS[track]} only)`, engine: 'local', model: QUALITY_MODEL,
    style: song.style, lyrics: track === 'vocals' ? song.lyrics : '', idea: song.idea || '',
    instrumental: track !== 'vocals', bpm: song.bpm ?? null, key: song.key || '', duration: song.duration ?? null,
    stemOf: song.id, stem: track,
  }, 'flac');
  return [stem];
}

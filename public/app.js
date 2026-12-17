// Desert Music Studio UI. All user text is rendered with textContent — never innerHTML.
import { STRUCTURES, buildSkeleton, checkLyrics } from './lyrics-tools.js';

const $ = (id) => document.getElementById(id);

const LANGUAGES = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese',
  ja: 'Japanese', ko: 'Korean', zh: 'Chinese', hi: 'Hindi', ru: 'Russian', ar: 'Arabic',
};
const IDEAS = [
  'An upbeat pop anthem about a summer road trip with friends',
  'A slow piano ballad about missing someone far away',
  'A gritty blues-rock song about a stubborn old truck',
  'A dreamy lo-fi track for studying on a rainy night',
];
const TAGS = ['[Intro]', '[Verse]', '[Pre-Chorus]', '[Chorus]', '[Bridge]', '[Guitar Solo]', '[Outro]'];
const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const KEYS = NOTES.flatMap((note) => [`${note} major`, `${note} minor`]);
const STEMS = { vocals: 'Vocals only', drums: 'Drums only', bass: 'Bass only', guitar: 'Guitar only', keyboard: 'Keys only' };
// The syllable check only makes sense for languages written in the Latin alphabet.
const CHECKABLE = new Set(['en', 'es', 'fr', 'de', 'it', 'pt']);
const STYLES = ['pop', 'rock', 'hip-hop', 'country', 'R&B', 'folk', 'EDM', 'jazz', 'lo-fi', 'female vocal', 'male vocal', 'acoustic guitar', 'piano', 'upbeat', 'melancholic'];

let state = { presets: [], drafting: false, mode: 'idea', engine: localStorage.getItem('cadence.engine') === 'cloud' ? 'cloud' : 'local', status: null, songs: [], jobs: [], playingId: null };
const setState = (patch) => { state = { ...state, ...patch }; };

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== false && value !== null && value !== undefined) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const clock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/* ---------- Engine status ---------- */
function renderStatus() {
  const { status, engine } = state;
  const local = status?.local;
  const cloudReady = Boolean(status?.cloud?.hasKey);
  $('dot-local').className = `dot ${!local ? '' : local.state === 'ready' ? 'ready' : local.state === 'starting' ? 'busy' : 'off'}`;
  $('dot-cloud').className = `dot ${cloudReady ? 'ready' : ''}`;
  document.querySelectorAll('[data-engine]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.engine === engine)));
  $('variations-field').hidden = engine === 'cloud';
  $('quality-field').hidden = engine === 'cloud' || !local?.quality;
  // The local engine sizes idea-mode songs itself, to fit the lyrics it writes.
  const autoLength = engine === 'local' && state.mode === 'idea';
  $('duration').disabled = autoLength;
  $('duration').title = autoLength ? 'In Simple idea mode the local engine chooses the length to fit the lyrics it writes.' : '';
  $('duration-label').textContent = autoLength ? 'Length (auto)' : 'Length';

  const note = $('engine-note');
  note.replaceChildren();
  let ready = true;
  if (!status) {
    note.textContent = 'Connecting…';
    ready = false;
  } else if (engine === 'cloud') {
    if (cloudReady) note.textContent = 'Cloud engine: ElevenLabs Music. Each song uses your ElevenLabs credits.';
    else {
      ready = false;
      note.append('Cloud engine needs an ElevenLabs API key. ', el('button', { type: 'button', onclick: openSettings }, 'Add one in Settings'));
    }
  } else if (local.state === 'ready') {
    note.textContent = 'Local engine ready — free and unlimited on your GPU. The first song takes longer while models load.';
  } else if (local.state === 'starting') {
    note.textContent = 'Local engine is starting… you can queue a song now.';
  } else if (local.state === 'not_installed') {
    note.textContent = 'Local engine is not installed. Use the Cloud engine, or reinstall the local one.';
    ready = false;
  } else {
    note.textContent = local.detail || 'Local engine is stopped. It restarts when you generate.';
  }
  $('generate').disabled = !ready;
  // Drafting uses the local engine's lyric writer, whichever engine makes the audio.
  $('draft').hidden = state.mode !== 'idea' || !local?.installed;
  $('draft').disabled = state.drafting;
  if (!state.drafting) $('draft').textContent = 'Write lyrics first';
}

async function refreshStatus() {
  const hadQuality = Boolean(state.status?.local?.quality);
  try {
    setState({ status: await api('/api/status') });
  } catch {
    setState({ status: null });
  }
  renderStatus();
  // Song cards offer "Split…" only once the studio model is known to be there.
  if (hadQuality !== Boolean(state.status?.local?.quality)) renderLibrary();
}

/* ---------- Library ---------- */
function songCard(song) {
  const playing = state.playingId === song.id;
  const meta = [song.bpm ? `${song.bpm} bpm` : '', song.key, song.duration ? clock(song.duration) : '', new Date(song.createdAt).toLocaleDateString()].filter(Boolean).join(' · ');
  const siblings = song.group && state.songs.some((s) => s.group === song.group && s.id !== song.id);
  const canSplit = state.status?.local?.quality && !song.stem;
  const details = el('div', { class: 'card-details', hidden: true },
    el('div', { class: 'style' }, song.style || ''),
    el('pre', {}, song.instrumental ? 'Instrumental' : (song.lyrics || 'No lyrics saved.')));
  return el('article', { class: `card${playing ? ' playing' : ''}`, 'data-id': song.id },
    el('div', { class: 'card-row' },
      el('button', { type: 'button', class: `play-btn${playing && !$('audio').paused ? ' pause' : ''}`, 'aria-label': `Play ${song.title}`, onclick: () => togglePlay(song) }),
      el('div', { class: 'card-main' },
        el('div', { class: 'card-title' }, song.title),
        el('div', { class: 'card-meta' }, el('span', { class: 'badge' }, song.engine === 'cloud' ? 'Cloud' : song.quality ? 'Studio' : 'Local'), meta)),
      el('div', { class: 'card-actions' },
        siblings ? el('button', { type: 'button', class: 'keep', title: 'Keep this take and delete the others', onclick: () => keepTake(song) }, 'Keep this take') : null,
        canSplit ? splitMenu(song) : null,
        el('button', { type: 'button', onclick: () => { details.hidden = !details.hidden; } }, 'Lyrics'),
        el('a', { href: song.url, download: `${song.title.replace(/[\\/:*?"<>|]/g, '')}.${song.url.split('.').pop()}` }, 'Download'),
        el('button', { type: 'button', onclick: () => deleteSong(song) }, 'Delete'))),
    details);
}

function jobCard(job) {
  const failed = job.status === 'error';
  return el('article', { class: `card job${failed ? ' error' : ''}` },
    el('div', { class: 'card-title' },
      el('span', {}, failed ? `Could not finish “${job.label}”` : `${job.verb || 'Composing'} “${job.label}”`),
      failed
        ? el('button', { type: 'button', class: 'ghost', onclick: () => { setState({ jobs: state.jobs.filter((j) => j.id !== job.id) }); renderJobs(); } }, 'Dismiss')
        : el('span', { class: 'elapsed' }, clock((Date.now() - job.startedAt) / 1000))),
    el('div', { class: 'card-meta' }, failed ? job.error : job.text),
    failed ? null : el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(Math.max(0.02, job.progress) * 100)}%` })));
}

const renderJobs = () => {
  $('jobs').replaceChildren(...state.jobs.map(jobCard));
  $('empty').hidden = state.songs.length > 0 || state.jobs.length > 0;
};

function renderLibrary() {
  renderJobs();
  $('songs').replaceChildren(...state.songs.map(songCard));
  $('empty').hidden = state.songs.length > 0 || state.jobs.length > 0;
  $('song-count').textContent = state.songs.length ? `${state.songs.length} saved` : '';
}

async function loadLibrary() {
  try {
    setState({ songs: (await api('/api/library')).songs });
  } catch (err) {
    showError(err.message);
  }
  renderLibrary();
}

function splitMenu(song) {
  const menu = el('select', { 'aria-label': `Split a part out of ${song.title}` },
    el('option', { value: '' }, 'Split…'),
    ...Object.entries(STEMS).map(([track, label]) => el('option', { value: track }, label)));
  menu.addEventListener('change', () => { const track = menu.value; menu.value = ''; if (track) splitSong(song, track); });
  return menu;
}

async function splitSong(song, track) {
  showError('');
  try {
    const { job } = await api(`/api/songs/${song.id}/stems`, { method: 'POST', body: { track } });
    setState({ jobs: [{ ...job, label: song.title, verb: `Splitting ${STEMS[track].toLowerCase()} from` }, ...state.jobs] });
    renderJobs();
    pollJob(job.id);
  } catch (err) {
    showError(err.message);
  }
}

async function keepTake(song) {
  const others = state.songs.filter((s) => s.group === song.group && s.id !== song.id);
  if (!confirm(`Keep “${song.title}” and delete the other ${others.length === 1 ? 'take' : `${others.length} takes`}? This removes the files from your computer.`)) return;
  try {
    for (const other of others) {
      await api(`/api/songs/${other.id}`, { method: 'DELETE' });
      if (state.playingId === other.id) { $('audio').pause(); $('player').hidden = true; setState({ playingId: null }); }
      setState({ songs: state.songs.filter((s) => s.id !== other.id) });
    }
  } catch (err) {
    showError(err.message);
  }
  renderLibrary();
}

async function deleteSong(song) {
  if (!confirm(`Delete “${song.title}”? This removes the file from your computer.`)) return;
  try {
    await api(`/api/songs/${song.id}`, { method: 'DELETE' });
    if (state.playingId === song.id) { $('audio').pause(); $('player').hidden = true; setState({ playingId: null }); }
    setState({ songs: state.songs.filter((s) => s.id !== song.id) });
    renderLibrary();
  } catch (err) {
    showError(err.message);
  }
}

/* ---------- Player ---------- */
function togglePlay(song) {
  const audio = $('audio');
  if (state.playingId === song.id) {
    if (audio.paused) audio.play(); else audio.pause();
    return;
  }
  setState({ playingId: song.id });
  audio.src = song.url;
  $('player-title').textContent = song.title;
  $('player').hidden = false;
  audio.play().catch((err) => showError(`Could not play this song: ${err.message}`));
}

function syncPlayer() {
  const audio = $('audio');
  $('player-toggle').classList.toggle('pause', !audio.paused);
  $('player-toggle').setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  $('player-time').textContent = clock(audio.currentTime);
  $('player-length').textContent = clock(audio.duration);
  if (!$('player-range').matches(':active')) $('player-range').value = audio.duration ? Math.round((audio.currentTime / audio.duration) * 1000) : 0;
}

/* ---------- Generate ---------- */
function showError(message) {
  $('form-error').textContent = message || '';
  $('form-error').hidden = !message;
}

async function pollJob(id) {
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    let job;
    try {
      ({ job } = await api(`/api/jobs/${id}`));
    } catch (err) {
      job = { status: 'error', error: `Lost contact with the app server: ${err.message}` };
    }
    if (job.status === 'done') {
      setState({ jobs: state.jobs.filter((j) => j.id !== id), songs: [...job.songs, ...state.songs] });
      renderLibrary();
      return;
    }
    setState({ jobs: state.jobs.map((j) => (j.id === id ? { ...j, ...job } : j)) });
    renderJobs();
    if (job.status === 'error') return;
  }
}

async function generate() {
  showError('');
  const body = {
    mode: state.mode, engine: state.engine,
    idea: $('idea').value, title: $('title').value, lyrics: $('lyrics').value, style: $('style').value,
    duration: $('duration').disabled ? 'auto' : $('duration').value, language: $('language').value,
    variations: Number($('variations').value), instrumental: $('instrumental').checked,
    bpm: $('bpm').value.trim() === '' ? null : Number($('bpm').value), key: $('key').value,
    quality: !$('quality-field').hidden && $('quality').checked,
  };
  const label = (state.mode === 'idea' ? body.idea : body.title || body.style).trim().slice(0, 48) || 'New song';
  $('generate').disabled = true;
  try {
    const { job } = await api('/api/generate', { method: 'POST', body });
    setState({ jobs: [{ ...job, label }, ...state.jobs] });
    renderLibrary();
    pollJob(job.id);
  } catch (err) {
    showError(err.message);
  } finally {
    renderStatus();
  }
}

/* ---------- Writing help ---------- */
function renderLineCheck() {
  const box = $('line-check');
  const text = $('lyrics').value;
  if (!text.trim() || !CHECKABLE.has($('language').value) || $('instrumental').checked) { box.hidden = true; return; }
  const issues = checkLyrics(text);
  box.hidden = false;
  box.className = `line-check${issues.length ? '' : ' ok'}`;
  if (!issues.length) { box.replaceChildren(el('h3', {}, 'Line lengths look even — easy to sing.')); return; }
  box.replaceChildren(
    el('h3', {}, `${issues.length} ${issues.length === 1 ? 'line' : 'lines'} may be hard to sing`),
    el('ul', {}, ...issues.map((issue) => el('li', {},
      el('button', { type: 'button', title: 'Go to this line', onclick: () => selectLine(issue.number) }, issue.text),
      el('small', {}, issue.note)))));
}

function selectLine(number) {
  const area = $('lyrics');
  const lines = area.value.split('\n');
  const start = lines.slice(0, number - 1).reduce((sum, line) => sum + line.length + 1, 0);
  area.focus();
  area.setSelectionRange(start, start + lines[number - 1].length);
}

function insertStructure(name) {
  const area = $('lyrics');
  if (area.value.trim() && !confirm('Replace the lyrics in the box with this empty structure?')) return;
  area.value = buildSkeleton(name);
  area.focus();
  area.setSelectionRange(area.value.indexOf('\n') + 1, area.value.indexOf('\n') + 1);
  updateCount();
}

function renderPresets() {
  $('preset-chips').replaceChildren(...state.presets.map((preset) => el('span', { class: 'chip preset', title: preset.style },
    el('span', { role: 'button', tabindex: '0', onclick: () => { $('style').value = preset.style; }, onkeydown: (e) => { if (e.key === 'Enter') $('style').value = preset.style; } }, preset.name),
    el('button', { type: 'button', 'aria-label': `Delete saved style ${preset.name}`, onclick: () => deletePreset(preset) }, '×'))));
}

async function loadPresets() {
  try {
    setState({ presets: (await api('/api/presets')).presets });
    renderPresets();
  } catch (err) {
    showError(err.message);
  }
}

async function savePreset() {
  showError('');
  const style = $('style').value.trim();
  if (!style) return showError('Write a style first, then save it.');
  const name = prompt('Name this style (saving under an existing name replaces it):');
  if (!name || !name.trim()) return;
  try {
    setState({ presets: (await api('/api/presets', { method: 'POST', body: { name: name.trim(), style } })).presets });
    renderPresets();
  } catch (err) {
    showError(err.message);
  }
}

async function deletePreset(preset) {
  if (!confirm(`Delete the saved style “${preset.name}”?`)) return;
  try {
    setState({ presets: (await api(`/api/presets/${preset.id}`, { method: 'DELETE' })).presets });
    renderPresets();
  } catch (err) {
    showError(err.message);
  }
}

/* ---------- Draft lyrics ---------- */
const LENGTHS = [30, 60, 120, 180, 240];

async function draftLyrics() {
  showError('');
  const idea = $('idea').value.trim();
  if (!idea) return showError('Describe the song you want first.');
  const started = Date.now();
  setState({ drafting: true });
  renderStatus();
  const tick = () => { $('draft').textContent = `Writing lyrics… ${clock((Date.now() - started) / 1000)}`; };
  tick();
  const timer = setInterval(tick, 1000);
  try {
    const { draft } = await api('/api/draft', { method: 'POST', body: { idea, language: $('language').value, instrumental: $('instrumental').checked } });
    $('title').value = draft.title;
    $('lyrics').value = draft.lyrics;
    $('style').value = draft.style;
    if (draft.duration) $('duration').value = String(LENGTHS.reduce((best, n) => (Math.abs(n - draft.duration) < Math.abs(best - draft.duration) ? n : best)));
    updateCount();
    setMode('lyrics');
    $('draft-note').textContent = `Draft written from “${idea.slice(0, 70)}”. Edit the lyrics, style or length, then press Generate song.`;
    $('draft-note').hidden = false;
    $('lyrics').focus();
  } catch (err) {
    showError(err.message);
  } finally {
    clearInterval(timer);
    setState({ drafting: false });
    renderStatus();
  }
}

/* ---------- Settings ---------- */
function openSettings() {
  $('eleven-key').value = '';
  $('key-state').textContent = state.status?.cloud?.hasKey ? 'A key is saved on this computer.' : 'No key saved.';
  $('settings').showModal();
}

async function saveKey(value) {
  try {
    const { cloud } = await api('/api/settings', { method: 'POST', body: { elevenLabsKey: value } });
    setState({ status: { ...state.status, cloud } });
    $('eleven-key').value = '';
    $('key-state').textContent = cloud.hasKey ? 'Key saved.' : 'Key removed.';
    renderStatus();
  } catch (err) {
    $('key-state').textContent = err.message;
  }
}

/* ---------- Wiring ---------- */
function setMode(mode) {
  setState({ mode });
  $('tab-idea').setAttribute('aria-selected', String(mode === 'idea'));
  $('tab-lyrics').setAttribute('aria-selected', String(mode === 'lyrics'));
  $('pane-idea').hidden = mode !== 'idea';
  $('pane-lyrics').hidden = mode !== 'lyrics';
  showError('');
  renderStatus();
}

function insertTag(tag) {
  const area = $('lyrics');
  const { selectionStart: start, selectionEnd: end, value } = area;
  const before = value.slice(0, start);
  const lead = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
  const insert = `${lead}${tag}\n`;
  area.value = before + insert + value.slice(end);
  area.selectionStart = area.selectionEnd = start + insert.length;
  area.focus();
  updateCount();
}

const updateCount = () => { $('lyrics-count').textContent = `${$('lyrics').value.length} / 4000`; renderLineCheck(); };

function init() {
  $('language').append(...Object.entries(LANGUAGES).map(([code, name]) => el('option', { value: code }, name)));
  $('idea-chips').append(...IDEAS.map((idea) => el('button', { type: 'button', class: 'chip', onclick: () => { $('idea').value = idea; $('idea').focus(); } }, idea)));
  $('tag-chips').append(...TAGS.map((tag) => el('button', { type: 'button', class: 'chip', onclick: () => insertTag(tag) }, tag)));
  $('style-chips').append(...STYLES.map((style) => el('button', { type: 'button', class: 'chip', onclick: () => {
    const input = $('style');
    const parts = input.value.split(',').map((p) => p.trim()).filter(Boolean);
    if (!parts.includes(style)) input.value = [...parts, style].join(', ');
  } }, style)));

  $('key').append(...KEYS.map((key) => el('option', { value: key }, key)));
  $('structure').append(el('option', { value: '' }, 'Structure…'), ...Object.keys(STRUCTURES).map((name) => el('option', { value: name }, name)));
  $('structure').addEventListener('change', () => { const name = $('structure').value; $('structure').value = ''; if (name) insertStructure(name); });
  $('save-preset').addEventListener('click', savePreset);
  $('language').addEventListener('change', renderLineCheck);
  $('instrumental').addEventListener('change', renderLineCheck);
  $('tab-idea').addEventListener('click', () => setMode('idea'));
  $('tab-lyrics').addEventListener('click', () => setMode('lyrics'));
  $('lyrics').addEventListener('input', updateCount);
  $('generate').addEventListener('click', generate);
  $('draft').addEventListener('click', draftLyrics);
  document.querySelectorAll('[data-engine]').forEach((button) => button.addEventListener('click', () => {
    setState({ engine: button.dataset.engine });
    localStorage.setItem('cadence.engine', state.engine);
    showError('');
    renderStatus();
  }));

  $('open-settings').addEventListener('click', openSettings);
  $('save-key').addEventListener('click', () => { const v = $('eleven-key').value.trim(); if (v) saveKey(v); });
  $('remove-key').addEventListener('click', () => saveKey(''));

  const audio = $('audio');
  for (const event of ['play', 'pause', 'timeupdate', 'loadedmetadata', 'ended']) audio.addEventListener(event, syncPlayer);
  for (const event of ['play', 'pause', 'ended']) audio.addEventListener(event, renderLibrary);
  audio.addEventListener('error', () => { if (audio.src) showError('This song file could not be played.'); });
  $('player-toggle').addEventListener('click', () => { if (audio.paused) audio.play(); else audio.pause(); });
  $('player-range').addEventListener('input', (e) => { if (audio.duration) audio.currentTime = (e.target.value / 1000) * audio.duration; });

  renderStatus();
  refreshStatus();
  loadLibrary();
  loadPresets();
  setInterval(refreshStatus, 4000);
  setInterval(() => { if (state.jobs.some((j) => j.status === 'running')) renderJobs(); }, 1000);
}

init();

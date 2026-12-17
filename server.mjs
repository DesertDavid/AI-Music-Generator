// Desert Music Studio — AI music generator. Zero-dependency Node server.
// Serves the UI, runs the local ACE-Step engine, and proxies the optional cloud engine.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEngine } from './lib/engine.mjs';
import { runLocalJob, runStemJob, draftSong, QUALITY_MODEL } from './lib/local.mjs';
import { runCloudJob } from './lib/cloud.mjs';
import { validateRequest, validateDraft, validatePreset, validateStem, HttpError } from './lib/validate.mjs';
import { createPresets } from './lib/presets.mjs';
import { createLibrary } from './lib/library.mjs';
import { loadEnv, saveEnvValue } from './lib/env.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const ENV_FILE = path.join(ROOT, '.env');
const PORT = Number(process.env.PORT) || 5177;
const HOST = '127.0.0.1';
const MAX_BODY = 64 * 1024;

const settings = loadEnv(ENV_FILE);
const library = createLibrary(path.join(ROOT, 'songs'));
// The engine sits in ./engine next to the app (older installs: ~/.cache/cadence-music/engine).
// Keep the whole path short: Windows cannot load the engine's GPU libraries from deep folders.
const LOCAL_ENGINE = path.join(ROOT, 'engine');
const ENGINE_DIR = settings.CADENCE_ENGINE_DIR
  || (fs.existsSync(LOCAL_ENGINE) ? LOCAL_ENGINE : path.join(os.homedir(), '.cache', 'cadence-music', 'engine'));
const engine = createEngine({ dir: ENGINE_DIR, logFile: path.join(ROOT, 'engine.log') });
const presets = createPresets(path.join(ROOT, 'presets.json'));
const jobs = new Map();
let drafting = false;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
    throw new HttpError(415, 'Expected application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

// Only this machine's browser may talk to the server (blocks DNS rebinding and cross-site posts).
function assertLocal(req) {
  const allowed = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
  if (!allowed.has(req.headers.host)) throw new HttpError(403, 'Forbidden host');
  const origin = req.headers.origin;
  if (origin && !allowed.has(origin.replace(/^https?:\/\//, ''))) throw new HttpError(403, 'Forbidden origin');
}

async function serveFile(res, req, file, type) {
  let stat;
  try { stat = await fsp.stat(file); } catch { throw new HttpError(404, 'Not found'); }
  if (!stat.isFile()) throw new HttpError(404, 'Not found');
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  fs.createReadStream(file).pipe(res);
}

function publicJob(job) {
  const { id, engine: eng, status, progress, text, songs, error, startedAt } = job;
  return { id, engine: eng, status, progress, text, songs, error, startedAt };
}

// Runs `work(update, jobId)` in the background and tracks it as a job the UI can poll.
function startJob(engineName, work) {
  const active = [...jobs.values()].filter((j) => j.status === 'running').length;
  if (active >= 3) throw new HttpError(429, 'Too many things in progress. Wait for one to finish.');
  const job = {
    id: crypto.randomUUID(), engine: engineName, status: 'running', progress: 0,
    text: 'Queued', songs: [], error: null, startedAt: Date.now(),
  };
  jobs.set(job.id, job);
  const update = (patch) => Object.assign(job, patch);
  work(update, job.id).then((songs) => update({ status: 'done', progress: 1, text: 'Done', songs }))
    .catch((err) => {
      console.error(`[job ${job.id}]`, err);
      update({ status: 'error', error: err.userMessage || err.message || 'Generation failed' });
    });
  return job;
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/status') {
    const local = { ...(await engine.status()), quality: engine.hasModel(QUALITY_MODEL) };
    return sendJson(res, 200, { local, cloud: { hasKey: Boolean(settings.ELEVENLABS_API_KEY) } });
  }
  if (route === 'GET /api/library') return sendJson(res, 200, { songs: await library.list() });
  if (route === 'POST /api/generate') {
    const request = validateRequest(await readJson(req));
    if (request.engine === 'cloud' && !settings.ELEVENLABS_API_KEY) throw new HttpError(400, 'Add an ElevenLabs API key in Settings first.');
    if (request.engine === 'local' && !(await engine.status()).installed) throw new HttpError(400, 'The local engine is not installed yet.');
    if (request.quality && !engine.hasModel(QUALITY_MODEL)) throw new HttpError(400, 'The studio-quality model is not downloaded.');
    const job = request.engine === 'cloud'
      ? startJob('cloud', (update) => runCloudJob({ request, apiKey: settings.ELEVENLABS_API_KEY, model: settings.ELEVENLABS_MUSIC_MODEL, library, update }))
      : startJob('local', (update, groupId) => runLocalJob({ request, engine, library, update, groupId }));
    return sendJson(res, 202, { job: publicJob(job) });
  }
  if (route === 'GET /api/presets') return sendJson(res, 200, { presets: await presets.list() });
  if (route === 'POST /api/presets') {
    const preset = validatePreset(await readJson(req));
    try {
      return sendJson(res, 200, { presets: await presets.add(preset) });
    } catch (err) {
      throw new HttpError(400, err.message);
    }
  }
  if (route === 'POST /api/draft') {
    const request = validateDraft(await readJson(req));
    if (!(await engine.status()).installed) throw new HttpError(400, 'Writing lyrics needs the local engine, which is not installed.');
    if (drafting) throw new HttpError(429, 'Already writing a draft. Wait for it to finish.');
    drafting = true;
    try {
      return sendJson(res, 200, { draft: await draftSong({ request, engine }) });
    } catch (err) {
      console.error('[draft]', err);
      throw new HttpError(502, `Could not write lyrics: ${String(err.message).split(/\r?\n/)[0].slice(0, 200)}`);
    } finally {
      drafting = false;
    }
  }
  if (route === 'POST /api/settings') {
    const body = await readJson(req);
    const key = typeof body.elevenLabsKey === 'string' ? body.elevenLabsKey.trim() : null;
    if (key === null || key.length > 200 || /\s/.test(key)) throw new HttpError(400, 'Invalid API key');
    settings.ELEVENLABS_API_KEY = key;
    await saveEnvValue(ENV_FILE, 'ELEVENLABS_API_KEY', key);
    return sendJson(res, 200, { cloud: { hasKey: Boolean(key) } });
  }
  const jobMatch = /^\/api\/jobs\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (jobMatch && req.method === 'GET') {
    const job = jobs.get(jobMatch[1]);
    if (!job) throw new HttpError(404, 'Unknown job');
    return sendJson(res, 200, { job: publicJob(job) });
  }
  const presetMatch = /^\/api\/presets\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (presetMatch && req.method === 'DELETE') return sendJson(res, 200, { presets: await presets.remove(presetMatch[1]) });
  const stemMatch = /^\/api\/songs\/([0-9a-f-]{36})\/stems$/.exec(url.pathname);
  if (stemMatch && req.method === 'POST') {
    const track = validateStem(await readJson(req));
    const song = await library.get(stemMatch[1]);
    if (!song) throw new HttpError(404, 'That song is no longer in the library.');
    if (!engine.hasModel(QUALITY_MODEL)) throw new HttpError(400, 'Splitting parts needs the studio-quality model, which is not downloaded.');
    const audioPath = library.audioPath(song.id, song.url.split('.').pop());
    const job = startJob('local', (update) => runStemJob({ song, track, audioPath, engine, library, update }));
    return sendJson(res, 202, { job: publicJob(job) });
  }
  const songMatch = /^\/api\/songs\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (songMatch && req.method === 'DELETE') {
    await library.remove(songMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  throw new HttpError(404, 'Not found');
}

const server = http.createServer(async (req, res) => {
  try {
    assertLocal(req);
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    const audio = /^\/songs\/([0-9a-f-]{36})\.(mp3|flac)$/.exec(url.pathname);
    if (audio) return await serveFile(res, req, library.audioPath(audio[1], audio[2]), MIME[`.${audio[2]}`]);
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found');
    return await serveFile(res, req, file, MIME[path.extname(file)] || 'application/octet-stream');
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Something went wrong on the server.' : err.message });
    else res.destroy();
  }
});

// start.bat sets CADENCE_OPEN so a double-click on the desktop icon ends with the app on screen.
function openBrowser() {
  if (!process.env.CADENCE_OPEN) return;
  spawn('cmd', ['/c', 'start', '', `http://localhost:${PORT}`], { windowsHide: true, stdio: 'ignore' })
    .on('error', (err) => console.error('Could not open the browser:', err.message));
}

server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log(`Desert Music Studio is already running at http://localhost:${PORT}`);
  openBrowser();
});

server.listen(PORT, HOST, () => {
  console.log(`Desert Music Studio is running at http://localhost:${PORT}`);
  console.log('Keep this window open while you use the app. Close it to stop.');
  engine.start();
  openBrowser();
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => { engine.stop(); process.exit(0); });
}
process.on('exit', () => engine.stop());

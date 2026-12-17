// Manages the local ACE-Step API server process and talks to it over HTTP.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const ENGINE_PORT = 8001;
const ENGINE_URL = `http://127.0.0.1:${ENGINE_PORT}`;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

export function createEngine({ dir, logFile }) {
  const exe = path.join(dir, '.venv', 'Scripts', 'acestep-api.exe');
  let child = null;
  let lastLine = '';
  let exitNote = '';

  const installed = () => fs.existsSync(exe);
  const hasModel = (name) => fs.existsSync(path.join(dir, 'checkpoints', name, 'model.safetensors'));

  async function healthy() {
    try {
      const res = await fetch(`${ENGINE_URL}/health`, { signal: AbortSignal.timeout(2500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function status() {
    if (await healthy()) return { installed: true, state: 'ready', detail: '' };
    if (!installed()) return { installed: false, state: 'not_installed', detail: `Engine not found in ${dir}` };
    if (child) return { installed: true, state: 'starting', detail: lastLine };
    return { installed: true, state: 'stopped', detail: exitNote };
  }

  async function start() {
    if (child || !installed() || (await healthy())) return;
    const log = fs.createWriteStream(logFile, { flags: 'w' });
    log.on('error', (err) => console.error('Engine log error:', err.message));
    exitNote = '';
    child = spawn(exe, [], {
      cwd: dir,
      windowsHide: true,
      env: {
        ...process.env,
        ACESTEP_API_HOST: '127.0.0.1',
        ACESTEP_API_PORT: String(ENGINE_PORT),
        ACESTEP_LM_MODEL_PATH: process.env.ACESTEP_LM_MODEL_PATH || 'acestep-5Hz-lm-1.7B',
        // The engine suggests the 0.6B planner for 8 GB cards, but with the song model parked in RAM
        // the 1.7B one fits (about 6 GB peak) and writes far more coherent lyrics.
        ACESTEP_LM_BACKEND: 'pt',
        // 8 GB cards: park the song model in system RAM while the lyric/vocal planner runs,
        // otherwise the two overflow VRAM and generation slows to a crawl.
        ACESTEP_OFFLOAD_DIT_TO_CPU: process.env.ACESTEP_OFFLOAD_DIT_TO_CPU || 'true',
        // Public models need no login; a stale saved Hugging Face token would make downloads fail.
        HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
        // Lets a request swap between the fast and the studio-quality model (one in memory at a time).
        ACESTEP_ON_DEMAND_MODEL_LOAD: 'true',
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });
    const onData = (chunk) => {
      log.write(chunk);
      const lines = chunk.toString('utf8').replace(ANSI, '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
      if (lines.length) lastLine = lines[lines.length - 1].slice(0, 200);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => { exitNote = `Could not start the engine: ${err.message}`; child = null; log.end(); });
    child.on('exit', (code) => {
      exitNote = `The engine stopped (exit code ${code}). See engine.log.`;
      child = null;
      log.end();
    });
    console.log('Starting the local music engine…');
  }

  function stop() {
    if (!child) return;
    // The engine spawns worker processes; /T takes the whole tree down with it.
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    child = null;
  }

  // With `upload`, the request is sent as a form with the audio file attached: the engine
  // refuses file paths in JSON, so source audio has to be uploaded.
  async function request(pathname, body, timeoutMs = 30000, upload = null) {
    let options = { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    if (upload) {
      const form = new FormData();
      for (const [key, value] of Object.entries(body)) form.append(key, String(value));
      form.append(upload.field, new Blob([await fsp.readFile(upload.path)]), path.basename(upload.path));
      options = { body: form };
    }
    const res = await fetch(`${ENGINE_URL}${pathname}`, { method: 'POST', ...options, signal: AbortSignal.timeout(timeoutMs) });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || (json.code && json.code !== 200)) {
      throw new Error(`Engine ${pathname} failed (${res.status}): ${json?.error || json?.detail || 'no details'}`);
    }
    return json.data;
  }

  async function fetchAudio(file) {
    const url = file.startsWith('/v1/audio') ? `${ENGINE_URL}${file}` : `${ENGINE_URL}/v1/audio?path=${encodeURIComponent(file)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`Could not fetch audio from the engine (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  return { status, start, stop, request, fetchAudio, healthy, hasModel };
}

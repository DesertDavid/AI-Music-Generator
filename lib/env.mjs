// Tiny .env reader/writer for local settings (the API key never leaves this machine's disk).
import fs from 'node:fs';
import fsp from 'node:fs/promises';

function parse(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2];
  }
  return out;
}

export function loadEnv(file) {
  const fromFile = fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : {};
  return {
    ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY || fromFile.ELEVENLABS_API_KEY || '',
    ELEVENLABS_MUSIC_MODEL: process.env.ELEVENLABS_MUSIC_MODEL || fromFile.ELEVENLABS_MUSIC_MODEL || 'music_v2_5',
    ...Object.fromEntries(Object.entries(fromFile).filter(([k]) => k.startsWith('CADENCE_'))),
  };
}

export async function saveEnvValue(file, key, value) {
  const current = fs.existsSync(file) ? parse(await fsp.readFile(file, 'utf8')) : {};
  const next = { ...current, [key]: value };
  if (!value) delete next[key];
  const text = Object.entries(next).map(([k, v]) => `${k}=${v}`).join('\n');
  await fsp.writeFile(file, text ? `${text}\n` : '', 'utf8');
}

// Song library on disk: songs/<id>.mp3 or .flac, plus songs/<id>.json metadata.
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const ID = /^[0-9a-f-]{36}$/;

export function createLibrary(dir) {
  const audioPath = (id, ext = 'mp3') => path.join(dir, `${id}.${ext}`);
  const metaPath = (id) => path.join(dir, `${id}.json`);

  async function add(audio, meta, ext = 'mp3') {
    await fsp.mkdir(dir, { recursive: true });
    const id = crypto.randomUUID();
    const song = { ...meta, id, url: `/songs/${id}.${ext}`, createdAt: Date.now() };
    await fsp.writeFile(audioPath(id, ext), audio);
    await fsp.writeFile(metaPath(id), JSON.stringify(song, null, 2), 'utf8');
    return song;
  }

  async function list() {
    let names;
    try { names = await fsp.readdir(dir); } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const songs = await Promise.all(names.filter((n) => n.endsWith('.json')).map(async (name) => {
      try { return JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')); } catch (err) {
        console.error(`Skipping unreadable song file ${name}:`, err.message);
        return null;
      }
    }));
    return songs.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
  }

  async function get(id) {
    if (!ID.test(id)) return null;
    try { return JSON.parse(await fsp.readFile(metaPath(id), 'utf8')); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function remove(id) {
    if (!ID.test(id)) throw new Error('Invalid song id');
    await Promise.all([audioPath(id, 'mp3'), audioPath(id, 'flac'), metaPath(id)].map((file) => fsp.rm(file, { force: true })));
  }

  return { add, get, list, remove, audioPath };
}

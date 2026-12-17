// Saved style presets, kept in one small JSON file.
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';

const MAX_PRESETS = 50;

export function createPresets(file) {
  async function list() {
    try {
      const data = JSON.parse(await fsp.readFile(file, 'utf8'));
      return Array.isArray(data) ? data : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      console.error('Could not read saved styles:', err.message);
      return [];
    }
  }

  const save = (presets) => fsp.writeFile(file, JSON.stringify(presets, null, 2), 'utf8');

  // Saving under an existing name replaces that preset.
  async function add({ name, style }) {
    const current = await list();
    const others = current.filter((p) => p.name.toLowerCase() !== name.toLowerCase());
    if (others.length >= MAX_PRESETS) throw new Error(`You can save up to ${MAX_PRESETS} styles. Delete one first.`);
    const next = [...others, { id: crypto.randomUUID(), name, style }];
    await save(next);
    return next;
  }

  async function remove(id) {
    const next = (await list()).filter((p) => p.id !== id);
    await save(next);
    return next;
  }

  return { list, add, remove };
}

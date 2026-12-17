// Cloud engine: ElevenLabs Music (POST /v1/music returns the finished audio file).
import { deriveTitle, LANGUAGES } from './validate.mjs';

const ENDPOINT = 'https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128';

export function buildCloudBody(request, model) {
  const parts = request.mode === 'idea' ? [request.idea] : [request.style];
  if (!request.instrumental && request.language !== 'en') parts.push(`Vocals sung in ${LANGUAGES[request.language]}.`);
  if (request.bpm) parts.push(`Tempo: ${request.bpm} BPM.`);
  if (request.key) parts.push(`Key: ${request.key}.`);
  if (request.mode === 'lyrics' && !request.instrumental) parts.push(`Use exactly these lyrics:\n${request.lyrics}`);
  return {
    prompt: parts.join('\n\n'),
    model_id: model,
    ...(request.duration ? { music_length_ms: request.duration * 1000 } : {}),
    ...(request.instrumental ? { force_instrumental: true } : {}),
  };
}

function explain(status, payload) {
  const detail = payload?.detail;
  const message = typeof detail === 'string' ? detail
    : detail?.message || (Array.isArray(detail) ? detail.map((d) => d.msg).join('; ') : '');
  const suggestion = detail?.data?.prompt_suggestion;
  if (status === 401) return 'ElevenLabs rejected the API key. Check it in Settings.';
  if (status === 402 || status === 403) return `ElevenLabs refused the request (the Music API needs a paid plan). ${message}`.trim();
  if (suggestion) return `ElevenLabs rejected the prompt. Try: "${suggestion}"`;
  return `ElevenLabs error ${status}${message ? `: ${message}` : ''}`;
}

export async function runCloudJob({ request, apiKey, model, library, update }) {
  update({ text: 'Composing in the cloud…', progress: 0.1 });
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(buildCloudBody(request, model)),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const err = new Error(`ElevenLabs request failed with ${res.status}`);
    err.userMessage = explain(res.status, payload);
    throw err;
  }
  const audio = Buffer.from(await res.arrayBuffer());
  if (!audio.length) throw new Error('ElevenLabs returned an empty file.');
  update({ text: 'Saving…', progress: 0.95 });
  const song = await library.add(audio, {
    title: deriveTitle(request), engine: 'cloud', model: `ElevenLabs ${model}`,
    style: request.style || request.idea, lyrics: request.instrumental ? '' : request.lyrics,
    idea: request.idea, instrumental: request.instrumental, bpm: null, key: '', duration: request.duration,
  });
  return [song];
}

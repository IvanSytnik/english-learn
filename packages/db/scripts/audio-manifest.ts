// packages/db/scripts/audio-manifest.ts
//
// Writes data/audio-vocab.json (committed): the clips `vocab:tts` made for
// the current jobs — [hash, durationMs, bytes], sorted by hash. A clip whose
// job is gone (an edited sentence) or whose MP3 is missing is left out, and
// the jobs still without a clip are counted. `vocab:upload-audio` uploads
// exactly these clips; `vocab:sync-audio` links exactly these.
//
// Usage (from packages/db): pnpm vocab:audio-manifest

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import {
  AUDIO_MANIFEST_URL,
  type AudioManifest,
  AudioManifestSchema,
  serializeAudioManifest,
  TTS_CACHE_URL,
  TTS_TOOLCHAIN,
  TTS_VOICE,
} from '../src/vocab/audio';

const lines = (url: URL): unknown[] =>
  existsSync(url)
    ? readFileSync(url, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as unknown)
    : [];

const jobs = new Set(
  z
    .array(z.object({ hash: z.string() }))
    .parse(lines(new URL('jobs.jsonl', TTS_CACHE_URL)))
    .map((j) => j.hash),
);
if (jobs.size === 0) throw new Error('No jobs: run `pnpm vocab:tts-jobs` first');
const clips = new Map<string, [string, number, number]>();
for (const c of z
  .array(z.object({ hash: z.string(), durationMs: z.number(), bytes: z.number() }))
  .parse(lines(new URL('clips.jsonl', TTS_CACHE_URL)))) {
  const file = new URL(`mp3/${c.hash}.mp3`, TTS_CACHE_URL);
  if (!jobs.has(c.hash) || !existsSync(file) || statSync(file).size !== c.bytes) continue;
  clips.set(c.hash, [c.hash, c.durationMs, c.bytes]);
}
const manifest: AudioManifest = AudioManifestSchema.parse({
  source: {
    model: 'Kokoro-82M v1.0 (Apache-2.0)',
    voice: TTS_VOICE,
    toolchain: TTS_TOOLCHAIN,
    format: 'audio/mpeg',
    updatedAt: new Date().toISOString(),
  },
  clips: [...clips.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
});
writeFileSync(AUDIO_MANIFEST_URL, serializeAudioManifest(manifest));
const bytes = manifest.clips.reduce((n, c) => n + c[2], 0);
const ms = manifest.clips.reduce((n, c) => n + c[1], 0);
console.log(
  `${manifest.clips.length} clips of ${jobs.size} jobs (${jobs.size - manifest.clips.length} without a clip) · ` +
    `${(bytes / 1e6).toFixed(1)} MB · ${(ms / 3_600_000).toFixed(2)} h → data/audio-vocab.json`,
);

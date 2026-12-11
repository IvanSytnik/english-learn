// packages/db/scripts/sync-vocab-audio.ts
//
// Writes the audio URLs of data/audio-vocab.json into the database: each
// lexeme's audioUrl (its headword) and each example's audioUrl (its sentence),
// as AUDIO_BASE_URL + the opaque key. The key is computed from what the row
// says now, so an edited sentence loses its stale audio. Run after
// `vocab:upload-audio`, and only after the schema that accepts example audio
// (B6.4b, LexemeExampleSchema.audioUrl) is deployed. Idempotent.
//
// Usage (from packages/db; DATABASE_URL and AUDIO_BASE_URL from .env):
//   pnpm vocab:sync-audio --dry-run   # counts only, no writes
//   pnpm vocab:sync-audio

import { createPrismaClient } from '../src/create-client';
import {
  lemmaKeysReadFromIpa,
  loadAudioManifest,
  parseAudioBaseUrl,
  syncAudio,
} from '../src/vocab/audio';
import { loadIpaData } from '../src/vocab/ipa-data';

async function main(): Promise<void> {
  const manifest = loadAudioManifest();
  const base = process.env.AUDIO_BASE_URL;
  if (!base) throw new Error('AUDIO_BASE_URL is not set (the public origin of the R2 bucket)');
  const baseUrl = parseAudioBaseUrl(base);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const dryRun = process.argv.includes('--dry-run');
  console.log(
    `Audio manifest: ${manifest.clips.length} clips · ${manifest.source.voice} · ` +
      `${manifest.source.toolchain} · base ${baseUrl}`,
  );
  console.log(`Target host: ${new URL(url).hostname}${dryRun ? ' (dry run)' : ''}`);

  const db = createPrismaClient(url, { log: ['error'] });
  try {
    const r = await syncAudio(
      db,
      {
        clips: new Set(manifest.clips.map(([hash]) => hash)),
        baseUrl,
        readFromIpa: lemmaKeysReadFromIpa(loadIpaData()),
      },
      { dryRun },
    );
    console.log(
      `${r.lexemes} lexemes: ${r.wordsWithAudio} headwords and ${r.examplesWithAudio}/${r.examples} ` +
        `examples with audio; ${r.changed} rows ${
          dryRun ? 'would change' : `changed, ${r.written} written (${r.chunks} chunks)`
        }`,
    );
    for (const w of r.wordsWithoutClip) console.log(`  no clip: ${w}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

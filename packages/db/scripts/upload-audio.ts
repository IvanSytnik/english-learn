// packages/db/scripts/upload-audio.ts
//
// Uploads the clips of data/audio-vocab.json from .cache/tts/mp3/ to R2 at
// their opaque keys (audio/vocab/<sha256>.mp3, V2-25). An object that is
// already there with the same size is skipped, so a re-run uploads nothing.
// Objects are immutable (a changed clip is a new key): cached for a year.
//
// Usage (from packages/db):
//   pnpm vocab:upload-audio --dry-run   # local files only: present / missing, no R2 calls
//   pnpm vocab:upload-audio             # R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
//                                       # R2_SECRET_ACCESS_KEY, R2_BUCKET from .env

import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { audioKey, loadAudioManifest, TTS_CACHE_URL } from '../src/vocab/audio';

const CONCURRENCY = 8;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main(): Promise<void> {
  const manifest = loadAudioManifest();
  const dryRun = process.argv.includes('--dry-run');
  const local = manifest.clips.map(([hash, , bytes]) => {
    const file = new URL(`mp3/${hash}.mp3`, TTS_CACHE_URL);
    return { hash, bytes, file, ok: existsSync(file) && statSync(file).size === bytes };
  });
  const missing = local.filter((c) => !c.ok);
  console.log(
    `${manifest.clips.length} clips in the manifest, ${missing.length} missing or changed locally`,
  );
  for (const c of missing.slice(0, 10)) console.log(`  missing: ${c.hash}`);
  if (missing.length > 0)
    throw new Error('Run `pnpm vocab:tts` and `pnpm vocab:audio-manifest` first');
  if (dryRun) return;

  const bucket = env('R2_BUCKET');
  const s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env('R2_ACCESS_KEY_ID'),
      secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
    },
  });
  let uploaded = 0;
  let skipped = 0;
  let next = 0;
  const worker = async () => {
    while (next < local.length) {
      const clip = local[next++] as (typeof local)[number];
      const Key = audioKey(clip.hash);
      try {
        const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key }));
        if (head.ContentLength === clip.bytes) {
          skipped += 1;
          continue;
        }
      } catch (error) {
        if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404))
          throw error;
      }
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key,
          Body: readFileSync(clip.file),
          ContentType: 'audio/mpeg',
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );
      uploaded += 1;
      if ((uploaded + skipped) % 1000 === 0) console.log(`  ${uploaded + skipped}/${local.length}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`${uploaded} uploaded, ${skipped} already there (bucket ${bucket})`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

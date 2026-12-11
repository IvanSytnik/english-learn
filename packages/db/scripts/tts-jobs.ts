// packages/db/scripts/tts-jobs.ts
//
// Writes the TTS jobs of the committed catalogue (src/vocab/audio.ts): one
// JSON line per distinct spoken unit — headwords (heteronyms from their IPA)
// and example sentences — to .cache/tts/jobs.jsonl, the input of `vocab:tts`.
// Reads only the committed data files; no database, no network.
//
// Usage (from packages/db): pnpm vocab:tts-jobs

import { mkdirSync, writeFileSync } from 'node:fs';
import { catalogueAudioJobs, TTS_CACHE_URL, TTS_TOOLCHAIN, TTS_VOICE } from '../src/vocab/audio';
import { loadCefrJDataset } from '../src/vocab/dataset';
import { loadExamplesSnapshot } from '../src/vocab/examples-snapshot';
import { loadIpaData } from '../src/vocab/ipa-data';
import { loadLocalizationSnapshot } from '../src/vocab/localization-snapshot';

const report = catalogueAudioJobs({
  lexemes: loadCefrJDataset().lexemes,
  ipa: loadIpaData(),
  localization: loadLocalizationSnapshot(),
  examples: loadExamplesSnapshot(),
});
mkdirSync(TTS_CACHE_URL, { recursive: true });
writeFileSync(
  new URL('jobs.jsonl', TTS_CACHE_URL),
  report.jobs.map((j) => `${JSON.stringify(j)}\n`).join(''),
);
console.log(
  `${report.jobs.length} jobs (${TTS_VOICE}, ${TTS_TOOLCHAIN}): ${report.words} headwords ` +
    `(${report.wordsFromIpa} read from IPA) and ${report.sentences} sentences → .cache/tts/jobs.jsonl`,
);

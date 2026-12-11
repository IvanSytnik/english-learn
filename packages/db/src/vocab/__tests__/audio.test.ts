import { describe, expect, it } from 'vitest';
import { AUDIO_URL_PATTERN } from '../../schemas/lexeme';
import {
  AudioManifestSchema,
  audioHash,
  audioKey,
  audioUrlFor,
  catalogueAudioJobs,
  ipaToKokoro,
  lemmaKeysReadFromIpa,
  parseAudioBaseUrl,
  READ_FROM_IPA_EXTRA,
  serializeAudioManifest,
  spokenWord,
  TTS_TOOLCHAIN,
  TTS_VOICE,
} from '../audio';
import { loadCefrJDataset } from '../dataset';
import { loadExamplesSnapshot } from '../examples-snapshot';
import { ipaOf, loadIpaData } from '../ipa-data';
import { loadLocalizationSnapshot } from '../localization-snapshot';

describe('ipaToKokoro', () => {
  it.each([
    ['a stress mark moves from the onset to the vowel', 'rɪˈkɔrd', 'ɹɪkˈɔɹd'],
    ['initial stress', 'ˈrɛkɚd', 'ɹˈɛkəɹd'],
    ['a one-syllable word gets primary stress', 'lɪv', 'lˈɪv'],
    ['diphthongs are one symbol', 'kloʊz', 'klˈOz'],
    ['aɪ', 'laɪv', 'lˈIv'],
    ['affricates and secondary stress', 'ˈɡrædʒəˌweɪt', 'ɡɹˈæʤəwˌAt'],
    ['r-coloured vowels', 'ˈmɝtʃɚ', 'mˈɜɹʧəɹ'],
    ['several words, each stressed', 'ɛr fɔrs', 'ˈɛɹ fˈɔɹs'],
  ])('%s', (_, ipa, kokoro) => {
    expect(ipaToKokoro(ipa)).toBe(kokoro);
  });

  it('refuses a symbol outside the IPA of ./ipa.ts', () => {
    expect(() => ipaToKokoro('lɪβ')).toThrow(/unknown symbol/u);
  });

  it('converts every IPA value of the committed file', () => {
    const ipa = loadIpaData();
    const values = [
      ...Object.values(ipa.entries),
      ...Object.values(ipa.byPos).flatMap((m) => Object.values(m)),
    ].filter((v): v is string => typeof v === 'string');
    expect(values.length).toBeGreaterThan(4000);
    for (const v of values) expect(() => ipaToKokoro(v), v).not.toThrow();
  });
});

describe('keys (V2-25)', () => {
  it('a hash covers the text, the phonemes, the voice and the toolchain', () => {
    const h = audioHash({ text: 'record' });
    expect(h).toMatch(/^[0-9a-f]{64}$/u);
    expect(audioHash({ text: 'record' })).toBe(h);
    expect(audioHash({ text: 'Record' })).not.toBe(h);
    expect(audioHash({ text: 'record', phonemes: 'ɹɪkˈɔɹd' })).not.toBe(h);
    expect(TTS_VOICE).toBe('af_heart');
    expect(TTS_TOOLCHAIN).toContain('f3ff357');
  });

  it('a URL is the origin and the opaque key, nothing else', () => {
    const h = audioHash({ text: 'apple' });
    expect(audioKey(h)).toBe(`audio/vocab/${h}.mp3`);
    const url = audioUrlFor('https://audio.example.org/', h);
    expect(url).toBe(`https://audio.example.org/audio/vocab/${h}.mp3`);
    expect(url).toMatch(AUDIO_URL_PATTERN);
  });

  it.each([
    ['plain http', 'http://audio.example.org'],
    ['a path', 'https://audio.example.org/lexemes'],
    ['a query', 'https://audio.example.org/?id=lx1'],
    ['a fragment', 'https://audio.example.org/#lx1'],
  ])('refuses a base URL with %s', (_, base) => {
    expect(() => parseAudioBaseUrl(base)).toThrow(/https origin/u);
  });
});

describe('spokenWord', () => {
  const readFromIpa = new Set(['live']);

  it('reads a heteronym from its IPA, any other word from its text', () => {
    expect(spokenWord({ lemma: 'live', lemmaKey: 'live', ipa: 'lɪv' }, readFromIpa)).toEqual({
      text: 'live',
      phonemes: 'lˈɪv',
    });
    expect(spokenWord({ lemma: 'apple', lemmaKey: 'apple', ipa: 'ˈæpəl' }, readFromIpa)).toEqual({
      text: 'apple',
    });
  });

  it('a heteronym without IPA falls back to its text', () => {
    expect(spokenWord({ lemma: 'live', lemmaKey: 'live', ipa: null }, readFromIpa)).toEqual({
      text: 'live',
    });
  });
});

describe('the committed catalogue', () => {
  const ipa = loadIpaData();
  const lexemes = loadCefrJDataset().lexemes;
  const report = catalogueAudioJobs({
    lexemes,
    ipa,
    localization: loadLocalizationSnapshot(),
    examples: loadExamplesSnapshot(),
  });

  it('one job per distinct spoken unit, sorted by hash', () => {
    expect(report.words).toBe(lexemes.length);
    const hashes = report.jobs.map((j) => j.hash);
    expect(new Set(hashes).size).toBe(hashes.length);
    expect([...hashes].sort()).toEqual(hashes);
    for (const j of report.jobs) expect(audioHash(j)).toBe(j.hash);
    // Every headword and every sentence is read; identical texts share a clip.
    expect(report.jobs.length).toBeLessThanOrEqual(report.words + report.sentences);
    expect(report.jobs.length).toBeGreaterThan(report.sentences);
  });

  it('the two parts of speech of a heteronym are read differently', () => {
    const readFromIpa = lemmaKeysReadFromIpa(ipa);
    for (const key of Object.keys(ipa.byPos)) {
      const senses = lexemes.filter((l) => l.lemmaKey === key);
      const hashes = new Set(
        senses.map((l) => audioHash(spokenWord({ ...l, ipa: ipaOf(ipa, l) }, readFromIpa))),
      );
      const ipas = new Set(senses.map((l) => ipaOf(ipa, l)));
      expect(hashes.size, key).toBe(ipas.size);
    }
    const live = lexemes.filter((l) => l.lemmaKey === 'live');
    expect(live.map((l) => spokenWord({ ...l, ipa: ipaOf(ipa, l) }, readFromIpa).phonemes)).toEqual(
      expect.arrayContaining(['lˈIv', 'lˈɪv']),
    );
  });

  it('every extra heteronym is a catalogue word with IPA', () => {
    for (const key of READ_FROM_IPA_EXTRA) {
      const senses = lexemes.filter((l) => l.lemmaKey === key);
      expect(senses.length, key).toBeGreaterThan(0);
      for (const l of senses) expect(ipaOf(ipa, l), key).toBeTruthy();
    }
  });

  it('no text can be taken for a pronunciation link by the synthesizer', () => {
    for (const j of report.jobs) {
      expect(j.text, j.text).not.toMatch(/\[[^\]]*\]\(/u);
      if (j.phonemes) {
        expect(j.phonemes).not.toContain('/');
        expect(j.text).not.toContain(']');
      }
    }
  });
});

describe('AudioManifestSchema', () => {
  const source = {
    model: 'Kokoro-82M v1.0 (Apache-2.0)',
    voice: TTS_VOICE,
    toolchain: TTS_TOOLCHAIN,
    format: 'audio/mpeg',
    updatedAt: '2026-11-28T10:00:00.000Z',
  };
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);

  it('round-trips through its serialization', () => {
    const manifest = AudioManifestSchema.parse({
      source,
      clips: [
        [a, 900, 7000],
        [b, 2100, 17000],
      ],
    });
    expect(AudioManifestSchema.parse(JSON.parse(serializeAudioManifest(manifest)))).toEqual(
      manifest,
    );
  });

  it.each([
    [
      'unsorted clips',
      [
        [b, 1, 1],
        [a, 1, 1],
      ],
    ],
    [
      'a duplicate clip',
      [
        [a, 1, 1],
        [a, 1, 1],
      ],
    ],
    ['a hash that is not sha256 hex', [['lx1', 1, 1]]],
  ])('refuses %s', (_, clips) => {
    expect(AudioManifestSchema.safeParse({ source, clips }).success).toBe(false);
  });

  it('refuses another voice or toolchain', () => {
    expect(
      AudioManifestSchema.safeParse({ source: { ...source, voice: 'am_michael' }, clips: [] })
        .success,
    ).toBe(false);
    expect(
      AudioManifestSchema.safeParse({ source: { ...source, toolchain: 'v0' }, clips: [] }).success,
    ).toBe(false);
  });
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AudioButton,
  type AudioHandle,
} from '@/app/[locale]/(student)/words/_components/audio-button';

/** B6.5 audio: one clip per button — lazy, labelled, autoplay once, a failed load disables it. */

const CLIP = `https://cdn.example.com/audio/vocab/${'ab'.repeat(32)}.mp3`;
const OTHER = `https://cdn.example.com/audio/vocab/${'cd'.repeat(32)}.mp3`;

let play: ReturnType<typeof vi.spyOn>;
let created: HTMLAudioElement[];
const RealAudio = globalThis.Audio;

beforeEach(() => {
  created = [];
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  globalThis.Audio = class extends RealAudio {
    constructor(src?: string) {
      super(src);
      created.push(this);
    }
  } as typeof Audio;
});
afterEach(() => {
  globalThis.Audio = RealAudio;
  vi.restoreAllMocks();
});

const button = (props: Partial<Parameters<typeof AudioButton>[0]> = {}) =>
  render(
    <AudioButton
      src={CLIP}
      label="Play the word"
      unavailableLabel="Audio is not available"
      {...props}
    />,
  );

describe('AudioButton', () => {
  it('a labelled button; nothing is fetched until it is pressed', () => {
    button();
    expect(screen.getByRole('button', { name: 'Play the word' })).toBeEnabled();
    expect(created).toHaveLength(0);
    expect(play).not.toHaveBeenCalled();
  });

  it('pressing plays the clip from the start, reusing one element', () => {
    button();
    const btn = screen.getByRole('button', { name: 'Play the word' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(created).toHaveLength(1);
    expect(created[0]?.src).toBe(CLIP);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('autoPlay plays once on arrival, not on re-render', () => {
    const { rerender } = button({ autoPlay: true });
    expect(play).toHaveBeenCalledTimes(1);
    rerender(<AudioButton src={CLIP} label="Again" unavailableLabel="x" autoPlay />);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('a refused play (no gesture yet) leaves the button usable', async () => {
    play.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    button({ autoPlay: true });
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Play the word' })).toBeEnabled();
  });

  it('a clip that fails to load: disabled, says audio is not available', () => {
    button();
    fireEvent.click(screen.getByRole('button', { name: 'Play the word' }));
    act(() => {
      created[0]?.dispatchEvent(new Event('error'));
    });
    const btn = screen.getByRole('button', { name: 'Audio is not available' });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('the handle plays it (the R key)', () => {
    const ref = createRef<AudioHandle>();
    button({ ref });
    act(() => ref.current?.play());
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('a new clip gets a new element', () => {
    const { rerender } = button();
    fireEvent.click(screen.getByRole('button'));
    rerender(<AudioButton src={OTHER} label="Play the word" unavailableLabel="x" />);
    fireEvent.click(screen.getByRole('button'));
    expect(created.map((a) => a.src)).toEqual([CLIP, OTHER]);
  });
});

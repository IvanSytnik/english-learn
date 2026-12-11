'use client';

import { cn } from '@englishlearn/ui';
import { Volume2, VolumeX } from 'lucide-react';
import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

/**
 * Plays one pronunciation clip (B6.5 audio): a word or a sentence read aloud,
 * from an opaque content-hash URL (V2-25). A real button with a label — the
 * clip is never the only way to the meaning, except on the listening cards,
 * which offer "Can't listen now". Nothing is fetched until the first play
 * (a word page has a clip per example). A clip that fails to load turns the
 * button into a disabled "not available" state; a play the browser refuses
 * (autoplay before any gesture) leaves it as it was — press it to listen.
 */

export type AudioHandle = { play: () => void };

export function AudioButton({
  src,
  label,
  unavailableLabel,
  autoPlay = false,
  size = 'md',
  className,
  ref,
}: {
  src: string;
  /** What pressing it plays ("Play the word"). */
  label: string;
  unavailableLabel: string;
  /** Play once when shown (a listening card's prompt). */
  autoPlay?: boolean;
  size?: 'md' | 'lg';
  className?: string;
  /** `play()` for a keyboard shortcut. */
  ref?: Ref<AudioHandle>;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);

  // A new clip: forget the old element, its state and its error.
  useEffect(() => {
    setFailed(false);
    setPlaying(false);
    return () => {
      audio.current?.pause();
      audio.current = null;
    };
  }, [src]);

  const play = useCallback(() => {
    if (failed) return;
    let el = audio.current;
    if (el === null) {
      el = new Audio(src);
      el.addEventListener('playing', () => setPlaying(true));
      el.addEventListener('ended', () => setPlaying(false));
      el.addEventListener('pause', () => setPlaying(false));
      el.addEventListener('error', () => {
        setPlaying(false);
        setFailed(true);
      });
      audio.current = el;
    }
    el.currentTime = 0;
    // Refused (no gesture yet) or interrupted: nothing to report — the
    // button stays, and a load error arrives as the element's error event.
    el.play()?.catch(() => setPlaying(false));
  }, [src, failed]);

  useImperativeHandle(ref, () => ({ play }), [play]);

  // Once per clip shown (callers key the button by its clip), not again when
  // `play` changes with `failed`.
  useEffect(() => {
    if (autoPlay) play();
  }, [autoPlay, src]);

  const Icon = failed ? VolumeX : Volume2;
  return (
    <button
      type="button"
      onClick={play}
      disabled={failed}
      aria-label={failed ? unavailableLabel : label}
      title={failed ? unavailableLabel : label}
      data-audio=""
      data-playing={playing ? '' : undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-control border border-line bg-surface text-ink shadow-soft transition-colors duration-(--duration-fast) ease-standard',
        'hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:text-ink-muted disabled:shadow-none',
        playing && 'border-accent text-accent',
        size === 'lg' ? 'size-16' : 'size-9',
        className,
      )}
    >
      <Icon aria-hidden="true" className={size === 'lg' ? 'size-8' : 'size-5'} />
    </button>
  );
}

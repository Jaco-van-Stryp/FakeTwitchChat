import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { NEVER, fromEvent } from 'rxjs';
import { takeUntil, firstValueFrom } from 'rxjs';

export const TTS_VOICES = ['ara', 'eve', 'rex', 'sal', 'leo'] as const;
export type TtsVoice = (typeof TTS_VOICES)[number];

@Injectable({ providedIn: 'root' })
export class TtsService {
  private readonly http = inject(HttpClient);

  readonly enabled = signal(false);
  readonly voice = signal<TtsVoice>('ara');

  private queue: string[] = [];
  private playing = false;
  private currentSource?: AudioBufferSourceNode;
  private playbackCtx?: AudioContext;

  // Separate context for speakAsync (host/AI streamer voice)
  private hostCtx?: AudioContext;
  private hostSource?: AudioBufferSourceNode;

  toggle(): void {
    this.enabled.update((v) => !v);
    if (!this.enabled()) this.stop();
  }

  speak(text: string): void {
    if (!this.enabled() || !text.trim()) return;
    this.queue.push(text);
    this.playNext();
  }

  private playNext(): void {
    if (this.playing || this.queue.length === 0) return;
    const text = this.queue.shift()!;
    this.playing = true;

    this.http
      .post('/api/tts', { text, voiceId: this.voice(), language: 'en' }, { responseType: 'arraybuffer' })
      .subscribe({
        next: async (buffer) => {
          try {
            if (!this.playbackCtx || this.playbackCtx.state === 'closed') {
              this.playbackCtx = new AudioContext();
            }
            if (this.playbackCtx.state === 'suspended') await this.playbackCtx.resume();
            const audioBuffer = await this.playbackCtx.decodeAudioData(buffer as ArrayBuffer);
            this.currentSource = this.playbackCtx.createBufferSource();
            this.currentSource.buffer = audioBuffer;
            this.currentSource.connect(this.playbackCtx.destination);
            this.currentSource.onended = () => {
              this.playing = false;
              this.currentSource = undefined;
              this.playNext();
            };
            this.currentSource.start();
          } catch {
            this.playing = false;
            this.playNext();
          }
        },
        error: () => {
          this.playing = false;
          this.playNext();
        },
      });
  }

  /** Speaks text and returns a Promise that resolves when audio finishes (or aborts). */
  async speakAsync(text: string, signal?: AbortSignal, voiceOverride?: string): Promise<void> {
    if (!text.trim() || signal?.aborted) return;

    // Stop any in-progress host audio
    try { this.hostSource?.stop(); } catch {}
    this.hostSource = undefined;

    const voiceId = voiceOverride ?? this.voice();
    const http$ = this.http.post('/api/tts', { text, voiceId, language: 'en' }, { responseType: 'arraybuffer' });

    let arrayBuffer: ArrayBuffer;
    try {
      arrayBuffer = await firstValueFrom(
        signal ? http$.pipe(takeUntil(fromEvent(signal, 'abort'))) : http$
      ) as ArrayBuffer;
    } catch { return; }

    if (signal?.aborted) return;

    if (!this.hostCtx || this.hostCtx.state === 'closed') {
      this.hostCtx = new AudioContext();
    }
    if (this.hostCtx.state === 'suspended') await this.hostCtx.resume();

    let audioBuffer: AudioBuffer;
    try {
      audioBuffer = await this.hostCtx.decodeAudioData(arrayBuffer);
    } catch { return; }

    if (signal?.aborted) return;

    return new Promise<void>((resolve) => {
      const source = this.hostCtx!.createBufferSource();
      this.hostSource = source;
      source.buffer = audioBuffer;
      source.connect(this.hostCtx!.destination);

      const done = () => {
        signal?.removeEventListener('abort', onAbort);
        if (this.hostSource === source) this.hostSource = undefined;
        resolve();
      };
      const onAbort = () => { try { source.stop(); } catch {} done(); };

      signal?.addEventListener('abort', onAbort, { once: true });
      source.onended = done;
      source.start();
    });
  }

  stop(): void {
    this.queue = [];
    try { this.currentSource?.stop(); } catch {}
    this.currentSource = undefined;
    this.playing = false;
    try { this.hostSource?.stop(); } catch {}
    this.hostSource = undefined;
  }
}

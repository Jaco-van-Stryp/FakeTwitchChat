import {
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, takeUntil } from 'rxjs';
import { DatePipe } from '@angular/common';
import { AudioCaptureService } from '../services/audio-capture.service';
import { SttService } from '../services/stt.service';

interface TranscriptSegment {
  id: number;
  text: string;
  speechFinal: boolean;
  timestamp: Date;
}

type Status = 'idle' | 'connecting' | 'listening' | 'error';

@Component({
  selector: 'app-voice-transcriber',
  imports: [DatePipe],
  templateUrl: './voice-transcriber.html',
  styleUrl: './voice-transcriber.css',
  providers: [AudioCaptureService, SttService],
})
export class VoiceTranscriber implements OnDestroy {
  @ViewChild('visualizer') private visualizerRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('transcriptPanel') private panelRef!: ElementRef<HTMLDivElement>;

  private readonly destroyRef = inject(DestroyRef);
  private readonly audio = inject(AudioCaptureService);
  private readonly stt = inject(SttService);

  readonly status = signal<Status>('idle');
  readonly isRecording = signal(false);
  readonly segments = signal<TranscriptSegment[]>([]);
  readonly partialText = signal('');
  readonly error = signal('');
  readonly language = signal('en');
  readonly interimResults = signal(true);

  readonly statusLabel = computed(
    () => ({ idle: 'STANDBY', connecting: 'CONNECTING', listening: 'LIVE', error: 'ERROR' }[this.status()]),
  );

  readonly canClear = computed(() => this.segments().length > 0);

  private stopSession$ = new Subject<void>();
  private animFrameId?: number;
  private segCounter = 0;

  async toggleRecording(): Promise<void> {
    if (this.isRecording()) this.stopRecording();
    else await this.startRecording();
  }

  private async startRecording(): Promise<void> {
    this.error.set('');
    this.status.set('connecting');
    this.stopSession$ = new Subject<void>();

    try {
      await this.audio.start(true);
      this.startVisualizer();

      const params = new URLSearchParams({
        sample_rate: '16000',
        encoding: 'pcm',
        interim_results: String(this.interimResults()),
        language: this.language(),
      });

      this.stt
        .connect(params)
        .pipe(takeUntil(this.stopSession$), takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (event) => {
            switch (event.type) {
              case 'transcript.created':
                this.status.set('listening');
                break;
              case 'transcript.partial': {
                const text = event.text ?? '';
                if (event.is_final || event.speech_final) {
                  this.addSegment(text, event.speech_final);
                  this.partialText.set('');
                } else {
                  this.partialText.set(text);
                }
                break;
              }
              case 'transcript.done': {
                const text = (event.text ?? '').trim();
                if (text) this.addSegment(text, false);
                this.partialText.set('');
                this.status.set('idle');
                break;
              }
              case 'error':
                this.error.set(event.message ?? 'Unknown error');
                break;
            }
            this.scrollPanel();
          },
          error: () => {
            this.error.set('WebSocket error — is the backend running on port 5124?');
            this.status.set('error');
            this.cleanupAudio();
          },
          complete: () => {
            if (this.status() === 'listening') this.status.set('idle');
            this.isRecording.set(false);
          },
        });

      this.audio.audioChunks$
        .pipe(takeUntil(this.stopSession$), takeUntilDestroyed(this.destroyRef))
        .subscribe((chunk) => this.stt.send(chunk));

      this.isRecording.set(true);
    } catch (err) {
      this.error.set(`Microphone access denied. ${err}`);
      this.status.set('error');
    }
  }

  private stopRecording(): void {
    this.stt.disconnect();
    this.stopSession$.next();
    this.stopSession$.complete();
    this.cleanupAudio();
    this.isRecording.set(false);
  }

  private cleanupAudio(): void {
    this.audio.dispose();
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = undefined;
    }
  }

  private startVisualizer(): void {
    const analyser = this.audio.analyser;
    if (!analyser) return;

    const canvas = this.visualizerRef.nativeElement;
    const ctx = canvas.getContext('2d')!;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvas.offsetWidth * dpr;
    canvas.height = canvas.offsetHeight * dpr;
    ctx.scale(dpr, dpr);

    const W = canvas.offsetWidth;
    const H = canvas.offsetHeight;
    const BAR_COUNT = 48;
    const BAR_W = 3;
    const gap = (W - BAR_COUNT * BAR_W) / (BAR_COUNT + 1);
    const step = Math.floor(dataArray.length / BAR_COUNT);

    const draw = () => {
      this.animFrameId = requestAnimationFrame(draw);
      analyser.getByteFrequencyData(dataArray);
      ctx.clearRect(0, 0, W, H);

      for (let i = 0; i < BAR_COUNT; i++) {
        const v = dataArray[i * step] / 255;
        const barH = Math.max(3, v * H * 0.85);
        const x = gap + i * (BAR_W + gap);
        const y = (H - barH) / 2;

        ctx.shadowColor = '#00e5ff';
        ctx.shadowBlur = v * 14;
        ctx.fillStyle = `rgba(0, 229, 255, ${0.3 + v * 0.7})`;
        ctx.fillRect(x, y, BAR_W, barH);
      }
    };

    draw();
  }

  private addSegment(text: string, speechFinal: boolean): void {
    this.segments.update((prev) => [
      ...prev,
      { id: ++this.segCounter, text: text.trim(), speechFinal, timestamp: new Date() },
    ]);
  }

  private scrollPanel(): void {
    setTimeout(() => {
      const panel = this.panelRef?.nativeElement;
      if (panel) panel.scrollTop = panel.scrollHeight;
    }, 0);
  }

  clearTranscript(): void {
    this.segments.set([]);
    this.partialText.set('');
  }

  async copyTranscript(): Promise<void> {
    const text = this.segments()
      .map((s) => s.text)
      .join('\n');
    await navigator.clipboard.writeText(text);
  }

  ngOnDestroy(): void {
    this.stopRecording();
  }
}

import {
  Component,
  DestroyRef,
  ElementRef,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, fromEvent, firstValueFrom } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { AudioCaptureService } from '../services/audio-capture.service';
import { SttService } from '../services/stt.service';
import { ChatService } from '../services/chat.service';
import { TtsService, TTS_VOICES } from '../services/tts.service';
import type { GeneratedChatMessage } from '../services/chat.service';
import { FILLER_MESSAGES } from './filler-messages';

interface TwitchMessage {
  id: number;
  username: string;
  message: string;
  color: string;
}

interface StreamerExchange {
  streamer: string;
  chatHighlights: string;
}

type Status = 'idle' | 'connecting' | 'live' | 'error';

const WORD_THRESHOLD         = 50;
const SILENCE_THRESHOLD_MS   = 2000;
const TAKEOVER_THRESHOLD_MS  = 30_000;
const TAKEOVER_PAUSE_MS      = 3000;
const FILLER_MIN_MS          = 4000;
const FILLER_MAX_MS          = 10_000;
const DRIP_RATE_MIN_MS       = 350;
const DRIP_RATE_MAX_MS       = 1500;
const MAX_MESSAGES           = 100;
const USERNAMES_PER_REQUEST  = 15;
const RECENT_CONTEXT         = 8;
const STREAMER_READ_PAUSE_MS = 2500;
const MAX_HISTORY_ROUNDS     = 4;

const USERNAME_COLORS = [
  '#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff', '#ff922b',
  '#cc5de8', '#f06595', '#74c0fc', '#a9e34b', '#ff6b81',
  '#20c997', '#fab005', '#e64980', '#339af0', '#51cf66',
  '#f76707', '#ae3ec9', '#1c7ed6', '#2f9e44', '#c92a2a',
];

@Component({
  selector: 'app-twitch-chat',
  templateUrl: './twitch-chat.html',
  styleUrl: './twitch-chat.css',
  providers: [AudioCaptureService, SttService],
})
export class TwitchChat {
  @ViewChild('chatPanel') private chatPanel!: ElementRef<HTMLDivElement>;

  private readonly destroyRef = inject(DestroyRef);
  private readonly audio      = inject(AudioCaptureService);
  private readonly stt        = inject(SttService);
  readonly chat               = inject(ChatService);
  readonly tts                = inject(TtsService);

  readonly ttsVoices = TTS_VOICES;

  // ── State signals ───────────────────────────────────────────────────────────
  readonly messages      = signal<TwitchMessage[]>([]);
  readonly status        = signal<Status>('idle');
  readonly isLive        = signal(false);
  readonly isGenerating  = signal(false);
  readonly isAutoStreamer = signal(false);
  readonly streamerVoice = signal<string>('eve');
  readonly streamerLine  = signal('');
  readonly error         = signal('');

  readonly statusLabel = computed(
    () => ({ idle: 'OFFLINE', connecting: 'CONNECTING', live: 'LIVE', error: 'ERROR' })[this.status()],
  );

  readonly streamerLinePlain = computed(() =>
    this.streamerLine().replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim()
  );

  // ── Private state ───────────────────────────────────────────────────────────
  private sttSub?:   Subscription;
  private audioSub?: Subscription;

  private queue: TwitchMessage[] = [];
  private dripTimer?:    ReturnType<typeof setTimeout>;
  private silenceTimer?: ReturnType<typeof setTimeout>;
  private takeoverTimer?: ReturnType<typeof setTimeout>;
  private fillerTimer?:  ReturnType<typeof setTimeout>;

  private liveAbort?:     AbortController;
  private streamerAbort?: AbortController;

  private streamerHistory: StreamerExchange[] = [];

  private isDripping       = false;
  private isSpeaking       = false;
  private isTakeover       = false;
  private generating       = false;
  private msgCounter       = 0;
  private colorMap         = new Map<string, string>();
  private transcriptBuffer = '';
  private lastTranscript   = '';

  // ── Public actions ──────────────────────────────────────────────────────────

  async toggleLive(): Promise<void> {
    if (this.isLive()) this.stopLive();
    else await this.startLive();
  }

  async toggleAutoStreamer(): Promise<void> {
    if (this.isAutoStreamer()) this.stopAutoStreamerMode();
    else await this.startAutoStreamerMode();
  }

  clearChat(): void {
    this.messages.set([]);
    this.queue = [];
  }

  // ── Human Live mode ─────────────────────────────────────────────────────────

  private async startLive(): Promise<void> {
    this.error.set('');
    this.status.set('connecting');

    try {
      await this.audio.start();
      await this.chat.ensureUsernames();
      this.initColorMap();

      const params = new URLSearchParams({
        sample_rate: '16000',
        encoding: 'pcm',
        interim_results: 'false',
        language: 'en',
      });

      this.sttSub = this.stt.connect(params)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (event) => {
            switch (event.type) {
              case 'transcript.created':
                this.status.set('live');
                this.startFillerDrip();
                break;
              case 'transcript.partial':
                if (event.speech_final) {
                  this.isSpeaking = true;
                  this.stopTakeover();
                  this.resetTakeoverTimer();
                  this.transcriptBuffer += ' ' + event.text;
                  this.lastTranscript = (this.lastTranscript + ' ' + (event.text ?? '')).slice(-400);
                  this.resetSilenceTimer();
                  this.maybeGenerate();
                }
                break;
              case 'transcript.done':
                if (event.text?.trim()) this.transcriptBuffer += ' ' + event.text;
                break;
            }
          },
          error: (err: Error) => {
            this.error.set(err.message);
            this.status.set('error');
          },
          complete: () => {
            if (this.status() === 'live') this.status.set('idle');
          },
        });

      this.audioSub = this.audio.audioChunks$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((chunk) => this.stt.send(chunk));

      this.isLive.set(true);
    } catch (err) {
      this.error.set(`Microphone access denied. ${err}`);
      this.status.set('error');
    }
  }

  private stopLive(): void {
    this.sttSub?.unsubscribe();
    this.audioSub?.unsubscribe();
    this.sttSub = this.audioSub = undefined;
    this.audio.dispose();

    clearTimeout(this.dripTimer);
    this.dripTimer = undefined;
    this.clearSilenceTimer();
    this.clearTakeoverTimer();
    this.stopTakeover();
    this.stopFillerDrip();

    this.isDripping       = false;
    this.isSpeaking       = false;
    this.queue            = [];
    this.transcriptBuffer = '';
    this.lastTranscript   = '';
    this.generating       = false;
    this.isGenerating.set(false);
    this.tts.stop();
    this.isLive.set(false);
    this.status.set('idle');
  }

  // ── Auto Streamer mode ──────────────────────────────────────────────────────

  private async startAutoStreamerMode(): Promise<void> {
    await this.chat.ensureUsernames();
    this.initColorMap();
    this.streamerHistory = [];
    this.streamerAbort = new AbortController();
    this.isAutoStreamer.set(true);
    this.startFillerDrip();
    this.runAutoStreamerLoop(this.streamerAbort.signal);
  }

  private async runAutoStreamerLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const recentChat = this.messages()
        .slice(-8)
        .map((m) => `${m.username}: ${m.message}`)
        .join('\n') || '(none)';

      // 1. Generate the next spoken segment
      let segment: string;
      try {
        segment = await firstValueFrom(
          this.chat.streamerSegment(this.streamerHistory, recentChat).pipe(
            takeUntil(fromEvent(signal, 'abort'))
          )
        );
      } catch { break; }

      if (signal.aborted) break;

      const clean = segment.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();

      // 2. Show what the AI is currently saying
      this.streamerLine.set(segment);

      // 3. Trigger chat generation in parallel (reacts to streamer's words)
      const chatGenDone = this.generateChatForStreamer(clean, signal);

      // 4. Speak the segment — this properly awaits until audio finishes
      await this.tts.speakAsync(segment, signal, this.streamerVoice());

      if (signal.aborted) break;

      this.streamerLine.set('');

      // 5. Pause — let chat drip in and let listeners "read"
      await delay(STREAMER_READ_PAUSE_MS, signal);
      if (signal.aborted) break;

      // 6. Wait for this round's chat generation to land
      try { await chatGenDone; } catch {}

      // 7. Record exchange for future context
      const chatSnapshot = this.messages().slice(-5).map((m) => m.message).join(' | ');
      this.streamerHistory.push({ streamer: clean, chatHighlights: chatSnapshot || '(no chat)' });
      if (this.streamerHistory.length > MAX_HISTORY_ROUNDS) this.streamerHistory.shift();
    }

    if (!signal.aborted) {
      this.isAutoStreamer.set(false);
      this.streamerLine.set('');
    }
  }

  private stopAutoStreamerMode(): void {
    this.streamerAbort?.abort();
    this.streamerAbort = undefined;
    this.stopFillerDrip();
    this.streamerLine.set('');
    this.streamerHistory = [];

    clearTimeout(this.dripTimer);
    this.dripTimer = undefined;
    this.isDripping = false;
    this.queue = [];
    this.tts.stop();
    this.isAutoStreamer.set(false);
  }

  private async generateChatForStreamer(transcript: string, signal: AbortSignal): Promise<void> {
    if (!transcript) return;

    const shuffled = [...this.chat.usernames()].sort(() => Math.random() - 0.5);
    const usernames = shuffled.slice(0, Math.min(USERNAMES_PER_REQUEST, shuffled.length));
    const recentMessages = this.messages()
      .slice(-RECENT_CONTEXT)
      .map((m) => ({ username: m.username, message: m.message }));

    try {
      const dtos = await firstValueFrom(
        this.chat.generate({ transcript, usernames, recentMessages }).pipe(
          takeUntil(fromEvent(signal, 'abort'))
        )
      );
      if (signal.aborted) return;

      const incoming = dtos.map((d) => ({
        id: ++this.msgCounter,
        username: d.username,
        message: d.message,
        color: this.colorMap.get(d.username) ?? this.randomColor(),
      }));
      this.queue.push(...incoming);
      this.startDrip();
    } catch {}
  }

  // ── Silence timer (2s → generate chat) ─────────────────────────────────────

  private resetSilenceTimer(): void {
    this.clearSilenceTimer();
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = undefined;
      this.isSpeaking = false;
      if (this.transcriptBuffer.trim()) this.doGenerate();
    }, SILENCE_THRESHOLD_MS);
  }

  private clearSilenceTimer(): void {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
  }

  // ── Takeover timer (30s → AI host TTS) ─────────────────────────────────────

  private resetTakeoverTimer(): void {
    this.clearTakeoverTimer();
    this.takeoverTimer = setTimeout(() => {
      this.takeoverTimer = undefined;
      if (!this.isSpeaking) this.startTakeover();
    }, TAKEOVER_THRESHOLD_MS);
  }

  private clearTakeoverTimer(): void {
    clearTimeout(this.takeoverTimer);
    this.takeoverTimer = undefined;
  }

  private startTakeover(): void {
    if (this.isTakeover) return;
    this.isTakeover = true;
    this.tts.stop();
    this.liveAbort = new AbortController();
    this.runTakeoverLoop(this.liveAbort.signal);
  }

  private async runTakeoverLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.isLive()) {
      const recentChat = this.messages().slice(-5).map((m) => `${m.username}: ${m.message}`).join('\n');
      let line: string;
      try {
        line = await firstValueFrom(
          this.chat.hostLine(recentChat, this.lastTranscript).pipe(
            takeUntil(fromEvent(signal, 'abort'))
          )
        );
      } catch { break; }

      if (signal.aborted) break;
      await this.tts.speakAsync(line.trim(), signal);
      if (signal.aborted) break;
      await delay(TAKEOVER_PAUSE_MS, signal);
    }
    if (!signal.aborted) this.isTakeover = false;
  }

  private stopTakeover(): void {
    if (!this.isTakeover) return;
    this.isTakeover = false;
    this.liveAbort?.abort();
    this.liveAbort = undefined;
    this.tts.stop();
  }

  // ── Filler drip ─────────────────────────────────────────────────────────────

  private startFillerDrip(): void {
    this.scheduleNextFiller();
  }

  private scheduleNextFiller(): void {
    if (!this.isLive() && !this.isAutoStreamer()) return;
    const ms = FILLER_MIN_MS + Math.random() * (FILLER_MAX_MS - FILLER_MIN_MS);
    this.fillerTimer = setTimeout(() => this.tickFiller(), ms);
  }

  private tickFiller(): void {
    if (!this.isLive() && !this.isAutoStreamer()) return;

    // Always drip filler when queue is low — regardless of whether the human is talking
    if (this.queue.length <= 1) {
      const msg = FILLER_MESSAGES[Math.floor(Math.random() * FILLER_MESSAGES.length)];
      const pool = this.chat.usernames();
      const username = pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : 'viewer';

      this.messages.update((prev) => {
        const m: TwitchMessage = {
          id: ++this.msgCounter,
          username,
          message: msg,
          color: this.colorMap.get(username) ?? this.randomColor(),
        };
        const all = [...prev, m];
        return all.length > MAX_MESSAGES ? all.slice(-MAX_MESSAGES) : all;
      });
      this.scrollToBottom();
    }

    this.scheduleNextFiller();
  }

  private stopFillerDrip(): void {
    clearTimeout(this.fillerTimer);
    this.fillerTimer = undefined;
  }

  // ── Human chat generation ───────────────────────────────────────────────────

  private maybeGenerate(): void {
    const words = this.transcriptBuffer.trim().split(/\s+/).filter(Boolean).length;
    if (words >= WORD_THRESHOLD) {
      this.clearSilenceTimer();
      this.doGenerate();
    }
  }

  private async doGenerate(): Promise<void> {
    if (this.generating) return;
    const text = this.transcriptBuffer.trim();
    if (!text) return;

    this.transcriptBuffer = '';
    this.generating = true;
    this.isGenerating.set(true);

    const shuffled = [...this.chat.usernames()].sort(() => Math.random() - 0.5);
    const usernames = shuffled.slice(0, Math.min(USERNAMES_PER_REQUEST, shuffled.length));
    const recentMessages = this.messages()
      .slice(-RECENT_CONTEXT)
      .map((m) => ({ username: m.username, message: m.message }));

    try {
      const dtos = await firstValueFrom(this.chat.generate({ transcript: text, usernames, recentMessages }));
      if (!this.isLive()) return;

      const incoming = dtos.map((d) => ({
        id: ++this.msgCounter,
        username: d.username,
        message: d.message,
        color: this.colorMap.get(d.username) ?? this.randomColor(),
      }));
      this.queue.push(...incoming);
      this.generating = false;
      this.isGenerating.set(false);
      this.startDrip();
      this.maybeGenerate();
    } catch {
      this.generating = false;
      this.isGenerating.set(false);
    }
  }

  // ── Drip queue ──────────────────────────────────────────────────────────────

  private initColorMap(): void {
    this.chat.usernames().forEach((name, i) =>
      this.colorMap.set(name, USERNAME_COLORS[i % USERNAME_COLORS.length])
    );
  }

  private randomColor(): string {
    return USERNAME_COLORS[Math.floor(Math.random() * USERNAME_COLORS.length)];
  }

  private startDrip(): void {
    if (this.isDripping) return;
    this.isDripping = true;
    this.drip();
  }

  private drip(): void {
    if (this.queue.length === 0) {
      this.isDripping = false;
      return;
    }

    const msg = this.queue.shift()!;
    this.messages.update((prev) => {
      const all = [...prev, msg];
      return all.length > MAX_MESSAGES ? all.slice(-MAX_MESSAGES) : all;
    });

    if (this.tts.enabled() && !this.isTakeover && !this.isAutoStreamer()) {
      this.tts.speak(msg.message);
    }

    this.scrollToBottom();

    const excess = Math.max(0, this.queue.length - 3);
    const rate = Math.max(DRIP_RATE_MIN_MS, DRIP_RATE_MAX_MS - excess * 120);
    this.dripTimer = setTimeout(() => this.drip(), rate);
  }

  private scrollToBottom(): void {
    setTimeout(() => {
      const el = this.chatPanel?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    }, 0);
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const id = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(id); resolve(); }, { once: true });
  });
}

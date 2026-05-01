import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

@Injectable()
export class AudioCaptureService {
  readonly audioChunks$ = new Subject<ArrayBuffer>();

  private audioCtx?: AudioContext;
  private workletNode?: AudioWorkletNode;
  private stream?: MediaStream;
  private _analyser?: AnalyserNode;

  get analyser(): AnalyserNode | undefined {
    return this._analyser;
  }

  async start(withAnalyser = false): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });

    this.audioCtx = new AudioContext({ sampleRate: 16000 });
    await this.audioCtx.audioWorklet.addModule('/audio-processor.worklet.js');

    this.workletNode = new AudioWorkletNode(this.audioCtx, 'audio-capture-processor');
    this.workletNode.port.onmessage = (e) => this.audioChunks$.next(e.data as ArrayBuffer);

    const source = this.audioCtx.createMediaStreamSource(this.stream);
    source.connect(this.workletNode);

    if (withAnalyser) {
      this._analyser = this.audioCtx.createAnalyser();
      this._analyser.fftSize = 256;
      this._analyser.smoothingTimeConstant = 0.75;
      source.connect(this._analyser);
    }
  }

  dispose(): void {
    this.workletNode?.disconnect();
    this._analyser?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.audioCtx?.close();
    this.workletNode = undefined;
    this._analyser = undefined;
    this.stream = undefined;
    this.audioCtx = undefined;
  }
}

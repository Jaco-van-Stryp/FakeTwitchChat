import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';

export type SttEvent =
  | { type: 'transcript.created' }
  | { type: 'transcript.partial'; text: string; speech_final: boolean; is_final: boolean }
  | { type: 'transcript.done'; text: string }
  | { type: 'error'; message: string };

@Injectable()
export class SttService {
  private ws?: WebSocket;

  connect(params: URLSearchParams): Observable<SttEvent> {
    return new Observable<SttEvent>((observer) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      this.ws = new WebSocket(`${proto}//${location.host}/api/stt/ws?${params}`);
      this.ws.binaryType = 'arraybuffer';

      this.ws.onmessage = (evt) => {
        try {
          observer.next(JSON.parse(evt.data as string) as SttEvent);
        } catch {}
      };

      this.ws.onerror = () => {
        observer.error(new Error('STT connection failed — is the backend running?'));
      };

      this.ws.onclose = () => observer.complete();

      return () => this.disconnect();
    });
  }

  send(data: ArrayBuffer | string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    }
  }

  disconnect(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'audio.done' }));
    }
    this.ws?.close();
    this.ws = undefined;
  }
}

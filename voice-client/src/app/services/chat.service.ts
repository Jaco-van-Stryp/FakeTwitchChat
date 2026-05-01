import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, firstValueFrom } from 'rxjs';

export interface GeneratedChatMessage {
  username: string;
  message: string;
}

export interface ChatHistoryEntry {
  username: string;
  message: string;
}

export interface GenerateChatRequest {
  transcript: string;
  usernames: string[];
  recentMessages: ChatHistoryEntry[];
}

@Injectable({ providedIn: 'root' })
export class ChatService {
  private readonly http = inject(HttpClient);
  private readonly _usernames = signal<string[]>([]);

  readonly usernames = this._usernames.asReadonly();

  async ensureUsernames(): Promise<void> {
    if (this._usernames().length > 0) return;
    try {
      const names = await firstValueFrom(
        this.http.post<string[]>('/api/twitch-chat/usernames', {})
      );
      if (names?.length) this._usernames.set(names);
    } catch {}
  }

  generate(req: GenerateChatRequest): Observable<GeneratedChatMessage[]> {
    return this.http.post<GeneratedChatMessage[]>('/api/twitch-chat/generate', req);
  }

  hostLine(recentChat: string, lastTranscript: string): Observable<string> {
    return this.http.post('/api/twitch-chat/host-line', { recentChat, lastTranscript }, { responseType: 'text' });
  }

  streamerSegment(history: { streamer: string; chatHighlights: string }[], recentChat: string): Observable<string> {
    return this.http.post('/api/twitch-chat/streamer-segment', { history, recentChat }, { responseType: 'text' });
  }
}

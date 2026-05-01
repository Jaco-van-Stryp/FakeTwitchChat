using System.Net.WebSockets;
using FakeTwitchChat.Models;
using OpenAI.Chat;

namespace FakeTwitchChat.Interfaces;

public interface IAiService
{
    // ── Chat ──────────────────────────────────────────────────────────────

    Task<string> ChatAsync(
        IEnumerable<ChatMessage> messages,
        bool jsonMode = false,
        CancellationToken ct = default);

    IAsyncEnumerable<string> ChatStreamAsync(
        IEnumerable<ChatMessage> messages,
        CancellationToken ct = default);

    // ── Speech to text (batch) ────────────────────────────────────────────

    Task<SttBatchResponse> TranscribeAsync(
        Stream audioStream,
        string fileName,
        string contentType,
        string? language = null,
        bool format = false,
        bool multichannel = false,
        bool diarize = false,
        CancellationToken ct = default);

    // ── Speech to text (real-time WebSocket) ─────────────────────────────

    Task StreamTranscribeAsync(
        WebSocket clientWs,
        string? language = null,
        int sampleRate = 16000,
        string encoding = "pcm",
        bool interimResults = false,
        int endpointing = 10,
        bool diarize = false,
        bool multichannel = false,
        int channels = 1,
        CancellationToken ct = default);

    // ── Text to speech ────────────────────────────────────────────────────

    Task<byte[]> TextToSpeechAsync(
        string text,
        string voiceId = "ara",
        string language = "en",
        CancellationToken ct = default);
}

using System.ClientModel;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Runtime.CompilerServices;
using System.Text;
using FakeTwitchChat.Interfaces;
using FakeTwitchChat.Models;
using FakeTwitchChat.Options;
using Microsoft.Extensions.Options;
using OpenAI;
using OpenAI.Chat;

namespace FakeTwitchChat.Services;

public class GrokService : IAiService
{
    private const string BaseUrl    = "https://api.x.ai/v1";
    private const string SttRestUrl = "https://api.x.ai/v1/stt";
    private const string SttWsUrl   = "wss://api.x.ai/v1/stt";
    private const string TtsRestUrl = "https://api.x.ai/v1/tts";

    private readonly IHttpClientFactory _http;
    private readonly string _apiKey;
    private readonly ChatClient _chat;

    public GrokService(IHttpClientFactory http, IOptions<GrokOptions> options)
    {
        _http   = http;
        _apiKey = options.Value.ApiKey;

        var client = new OpenAIClient(
            new ApiKeyCredential(_apiKey),
            new OpenAIClientOptions { Endpoint = new Uri(BaseUrl) });

        _chat = client.GetChatClient(GrokModels.Text);
    }

    // ── Chat ──────────────────────────────────────────────────────────────

    public async Task<string> ChatAsync(
        IEnumerable<ChatMessage> messages,
        bool jsonMode = false,
        CancellationToken ct = default)
    {
        try
        {
            var options = jsonMode 
                ? new ChatCompletionOptions { ResponseFormat = ChatResponseFormat.CreateJsonObjectFormat() } 
                : null;

            var result = await _chat.CompleteChatAsync(messages.ToList(), options, cancellationToken: ct);
            return result.Value.Content[0].Text;
        }
        catch (ClientResultException ex)
        {
            var body = ex.GetRawResponse()?.Content.ToString() ?? "(no body)";
            throw new InvalidOperationException(
                $"xAI chat failed [{ex.Status}] using model '{GrokModels.Text}': {body}", ex);
        }
    }

    public async IAsyncEnumerable<string> ChatStreamAsync(
        IEnumerable<ChatMessage> messages,
        [EnumeratorCancellation] CancellationToken ct = default)
    {
        await foreach (var update in _chat.CompleteChatStreamingAsync(
            messages.ToList(), cancellationToken: ct))
        {
            foreach (var part in update.ContentUpdate)
            {
                if (!string.IsNullOrEmpty(part.Text))
                    yield return part.Text;
            }
        }
    }

    // ── Text to speech ────────────────────────────────────────────────────

    public async Task<byte[]> TextToSpeechAsync(
        string text,
        string voiceId = "ara",
        string language = "en",
        CancellationToken ct = default)
    {
        using var client = _http.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", _apiKey);

        var payload = new { text, voice_id = voiceId, language };
        var response = await client.PostAsJsonAsync(TtsRestUrl, payload, ct);

        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException($"xAI TTS failed [{(int)response.StatusCode}]: {body}");
        }

        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    // ── STT batch ─────────────────────────────────────────────────────────

    public async Task<SttBatchResponse> TranscribeAsync(
        Stream audioStream,
        string fileName,
        string contentType,
        string? language = null,
        bool format = false,
        bool multichannel = false,
        bool diarize = false,
        CancellationToken ct = default)
    {
        using var client = _http.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", _apiKey);

        using var form = new MultipartFormDataContent();

        if (format)               form.Add(new StringContent("true"),   "format");
        if (language is not null) form.Add(new StringContent(language), "language");
        if (multichannel)         form.Add(new StringContent("true"),   "multichannel");
        if (diarize)              form.Add(new StringContent("true"),   "diarize");

        var fileContent = new StreamContent(audioStream);
        fileContent.Headers.ContentType = new MediaTypeHeaderValue(contentType);
        form.Add(fileContent, "file", fileName);

        var response = await client.PostAsync(SttRestUrl, form, ct);
        response.EnsureSuccessStatusCode();

        return (await response.Content.ReadFromJsonAsync<SttBatchResponse>(ct))!;
    }

    // ── STT streaming (WebSocket proxy) ───────────────────────────────────

    public async Task StreamTranscribeAsync(
        WebSocket clientWs,
        string? language = null,
        int sampleRate = 16000,
        string encoding = "pcm",
        bool interimResults = false,
        int endpointing = 10,
        bool diarize = false,
        bool multichannel = false,
        int channels = 1,
        CancellationToken ct = default)
    {
        var query = BuildSttQuery(
            sampleRate, encoding, interimResults,
            endpointing, language, diarize, multichannel, channels);

        using var xaiWs = new ClientWebSocket();
        xaiWs.Options.SetRequestHeader("Authorization", $"Bearer {_apiKey}");
        await xaiWs.ConnectAsync(new Uri($"{SttWsUrl}?{query}"), ct);

        var created = await ReceiveFullMessageAsync(xaiWs, ct);
        await SendTextAsync(clientWs, created, ct);

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var toXai    = ForwardClientToXaiAsync(clientWs, xaiWs, cts.Token);
        var toClient = ForwardXaiToClientAsync(xaiWs, clientWs, cts.Token);

        await Task.WhenAny(toXai, toClient);
        cts.Cancel();
        await Task.WhenAll(toXai.ContinueWith(_ => { }), toClient.ContinueWith(_ => { }));
    }

    private static async Task ForwardClientToXaiAsync(
        WebSocket clientWs, ClientWebSocket xaiWs, CancellationToken ct)
    {
        var buffer = new byte[8192];
        while (clientWs.State == WebSocketState.Open && xaiWs.State == WebSocketState.Open)
        {
            var result = await clientWs.ReceiveAsync(buffer, ct);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                await SendTextAsync(xaiWs, "{\"type\":\"audio.done\"}", ct);
                return;
            }
            await xaiWs.SendAsync(buffer.AsMemory(0, result.Count),
                result.MessageType, result.EndOfMessage, ct);
        }
    }

    private static async Task ForwardXaiToClientAsync(
        ClientWebSocket xaiWs, WebSocket clientWs, CancellationToken ct)
    {
        while (xaiWs.State == WebSocketState.Open && clientWs.State == WebSocketState.Open)
        {
            var msg = await ReceiveFullMessageAsync(xaiWs, ct);
            await SendTextAsync(clientWs, msg, ct);
            if (msg.Contains("\"transcript.done\"")) return;
        }
    }

    private static async Task<string> ReceiveFullMessageAsync(
        ClientWebSocket ws, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        var buffer = new byte[4096];
        WebSocketReceiveResult result;
        do
        {
            result = await ws.ReceiveAsync(buffer, ct);
            ms.Write(buffer, 0, result.Count);
        } while (!result.EndOfMessage);
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    private static Task SendTextAsync(WebSocket ws, string text, CancellationToken ct) =>
        ws.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct);

    private static Task SendTextAsync(ClientWebSocket ws, string text, CancellationToken ct) =>
        ws.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct);

    private static string BuildSttQuery(
        int sampleRate, string encoding, bool interimResults,
        int endpointing, string? language, bool diarize,
        bool multichannel, int channels)
    {
        var parts = new List<string>
        {
            $"sample_rate={sampleRate}",
            $"encoding={Uri.EscapeDataString(encoding)}",
            $"endpointing={endpointing}",
        };
        if (interimResults)       parts.Add("interim_results=true");
        if (language is not null) parts.Add($"language={Uri.EscapeDataString(language)}");
        if (diarize)              parts.Add("diarize=true");
        if (multichannel)         parts.Add($"multichannel=true&channels={channels}");
        return string.Join("&", parts);
    }
}

using FakeTwitchChat.Interfaces;
using Microsoft.AspNetCore.Mvc;
using System.Net.WebSockets;

namespace FakeTwitchChat.Controllers;

[ApiController]
[Route("api/stt")]
public class SttController(IAiService aiService) : ControllerBase
{
    /// <summary>
    /// Batch transcription — POST an audio file, get back a full transcript.
    /// </summary>
    [HttpPost]
    [Consumes("multipart/form-data")]
    public async Task<IActionResult> Transcribe(
        IFormFile file,
        [FromForm] string? language = null,
        [FromForm] bool format = false,
        [FromForm] bool multichannel = false,
        [FromForm] bool diarize = false)
    {
        await using var stream = file.OpenReadStream();
        var result = await aiService.TranscribeAsync(
            stream,
            file.FileName,
            file.ContentType,
            language,
            format,
            multichannel,
            diarize,
            HttpContext.RequestAborted);

        return Ok(result);
    }

    /// <summary>
    /// Streaming transcription — upgrade to WebSocket, then stream raw PCM audio
    /// as binary frames and receive JSON transcript events.
    ///
    /// Query params mirror the xAI WebSocket API:
    ///   language, sample_rate, encoding, interim_results, endpointing,
    ///   diarize, multichannel, channels
    ///
    /// Client protocol:
    ///   1. Connect (WebSocket upgrade)
    ///   2. Wait for {"type":"transcript.created"} from the server
    ///   3. Send raw audio as binary frames (100 ms chunks recommended)
    ///   4. Send {"type":"audio.done"} (text frame) to flush the final transcript
    ///   5. Receive {"type":"transcript.done"} — connection closes
    /// </summary>
    [HttpGet("ws")]
    public async Task Stream(
        [FromQuery] string? language = null,
        [FromQuery(Name = "sample_rate")] int sampleRate = 16000,
        [FromQuery] string encoding = "pcm",
        [FromQuery(Name = "interim_results")] bool interimResults = false,
        [FromQuery] int endpointing = 10,
        [FromQuery] bool diarize = false,
        [FromQuery] bool multichannel = false,
        [FromQuery] int channels = 1)
    {
        if (!HttpContext.WebSockets.IsWebSocketRequest)
        {
            HttpContext.Response.StatusCode = StatusCodes.Status400BadRequest;
            await HttpContext.Response.WriteAsync(
                "This endpoint only accepts WebSocket connections.");
            return;
        }

        using var ws = await HttpContext.WebSockets.AcceptWebSocketAsync();

        await aiService.StreamTranscribeAsync(
            ws, language, sampleRate, encoding, interimResults,
            endpointing, diarize, multichannel, channels,
            HttpContext.RequestAborted);

        if (ws.State == WebSocketState.Open)
        {
            await ws.CloseAsync(
                WebSocketCloseStatus.NormalClosure,
                "Transcription complete",
                CancellationToken.None);
        }
    }
}

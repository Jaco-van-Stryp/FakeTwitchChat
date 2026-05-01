using FakeTwitchChat.Interfaces;
using FakeTwitchChat.Models;
using Microsoft.AspNetCore.Mvc;

namespace FakeTwitchChat.Controllers;

[ApiController]
[Route("api/tts")]
public class TtsController(IAiService aiService) : ControllerBase
{
    [HttpPost]
    public async Task<IActionResult> Speak([FromBody] TtsRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Text))
            return BadRequest("Text cannot be empty.");

        try
        {
            var audio = await aiService.TextToSpeechAsync(request.Text, request.VoiceId, request.Language, ct);
            return File(audio, "audio/mpeg");
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(502, ex.Message);
        }
    }
}

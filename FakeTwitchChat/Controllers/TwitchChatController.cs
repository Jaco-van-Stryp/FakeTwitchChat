using FakeTwitchChat.Interfaces;
using FakeTwitchChat.Models;
using Microsoft.AspNetCore.Mvc;
using OpenAI.Chat;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace FakeTwitchChat.Controllers;

[ApiController]
[Route("api/twitch-chat")]
public partial class TwitchChatController(IAiService aiService) : ControllerBase
{
    private static readonly JsonSerializerOptions JsonOpts =
        new() { PropertyNameCaseInsensitive = true };

    private const string UsernameSystemPrompt = """
        Generate YouTube live stream viewer usernames that feel like real people, not gamers.
        Mostly: first name + number (james4821, sarah_m, tomk92), first + last initial (mikej, lisac),
        or simple descriptors (quietwatcher, justhere2learn, nightowl_dev).
        Avoid gamer tags, anime refs, or anything that screams "fake account". No spaces. Mostly lowercase.
        Return ONLY valid JSON with no markdown: {"usernames":["..."]}
        """;

    private const string ChatSystemPrompt = """
        You simulate YouTube live stream chat. Viewers are real, engaged people watching a live stream.

        Example — streamer says "I just built my first PC, took me literally all day":
        ["wait you did it yourself??", "first builds always take forever lol", "what specs did you go with", "that's actually impressive ngl", "the cable management struggle is real", "how much did the whole thing cost roughly", "same thing happened to me", "did anything go wrong during the build", "I still haven't built mine yet, maybe this is a sign", "worth it once it posts though"]

        Rules for every response:
        - React to something SPECIFIC the streamer said — do NOT invent unrelated topics.
        - Short messages (<10 words). 1-2 longer ones are fine.
        - Write like a normal person texting, not a meme account. No streamer emotes or slang.
        - 1-2 messages can use @1 @2 to reply to someone visible in recent chat.
        Return ONLY valid JSON: {"messages":["..."]}
        """;

    private record UsernameResponse(string[] Usernames);
    private record ChatResponse(string[] Messages);

    [HttpPost("usernames")]
    public async Task<IActionResult> GenerateUsernames(CancellationToken ct)
    {
        var messages = new List<ChatMessage>
        {
            new SystemChatMessage(UsernameSystemPrompt),
            new UserChatMessage("Generate 100 usernames."),
        };

        var raw = await aiService.ChatAsync(messages, jsonMode: true, ct: ct);
        var json = CleanJson(raw);

        try
        {
            var result = JsonSerializer.Deserialize<UsernameResponse>(json, JsonOpts);
            return Ok(result?.Usernames ?? []);
        }
        catch (JsonException)
        {
            return StatusCode(502, $"AI returned malformed JSON: {raw}");
        }
    }

    [HttpPost("generate")]
    public async Task<IActionResult> Generate(
        [FromBody] GenerateChatRequest request,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Transcript))
            return BadRequest("Transcript cannot be empty.");

        var historyBuffer = request.RecentMessages.Length > 5
            ? request.RecentMessages[^5..]
            : request.RecentMessages;

        var recentChat = historyBuffer.Length > 0
            ? string.Join("\n", historyBuffer.Select(m => $"{m.Username}: {m.Message}"))
            : "(none)";

        var userMessage = $"""
            Streamer just said: "{request.Transcript}"

            Recent chat:
            {recentChat}

            Generate 10 messages. Most should react to something specific the streamer said.
            """;

        var messages = new List<ChatMessage>
        {
            new SystemChatMessage(ChatSystemPrompt),
            new UserChatMessage(userMessage),
        };

        var raw = await aiService.ChatAsync(messages, jsonMode: true, ct: ct);
        var json = CleanJson(raw);

        try
        {
            var result = JsonSerializer.Deserialize<ChatResponse>(json, JsonOpts);
            var rawMessages = result?.Messages ?? [];

            var availablePool = request.Usernames.Length > 0
                ? request.Usernames
                : ["viewer1", "viewer2", "viewer3"];

            var shuffled = availablePool.OrderBy(_ => Random.Shared.Next()).ToArray();
            var batchUsernames = Enumerable.Range(0, rawMessages.Length)
                .Select(i => shuffled[i % shuffled.Length])
                .ToArray();

            var generatedMessages = new List<GeneratedChatMessage>(rawMessages.Length);

            for (int i = 0; i < rawMessages.Length; i++)
            {
                var msg = PlaceholderRegex().Replace(rawMessages[i], match =>
                {
                    if (int.TryParse(match.Groups[1].Value, out int idx) && idx > 0 && idx <= batchUsernames.Length)
                        return $"@{batchUsernames[idx - 1]}";
                    return match.Value;
                });

                generatedMessages.Add(new GeneratedChatMessage(batchUsernames[i], msg));
            }

            return Ok(generatedMessages);
        }
        catch (JsonException)
        {
            return StatusCode(502, $"AI returned malformed JSON: {raw}");
        }
    }

    private const string StreamerSystemPrompt = """
        You are an AI live streamer entertaining a YouTube audience.
        Generate your next spoken segment — a natural continuation of the stream.

        You can: react to something from chat without actually mentioning any usernames, continue or wrap up a previous thought, start a new topic or story,
        ask the audience a question, go on a tangent, or comment on whatever feels natural.

        Use emotion markers inline where they fit: [laughing], [excited], [surprised], [whispers], [thoughtful], [amused], [sighing], [confused].
        Example: "Wait, someone in chat just said that? [laughing] No way, that's actually kind of genius."

        2–6 sentences. Sound like a genuinely entertaining real person.
        Never start with: "so", "alright", "ok so", "hey chat", "welcome back".
        Vary your energy — sometimes high, sometimes low-key, sometimes reflective.
        Return plain text only — no JSON, no formatting.
        """;

    [HttpPost("streamer-segment")]
    public async Task<IActionResult> StreamerSegment(
        [FromBody] StreamerSegmentRequest request,
        CancellationToken ct)
    {
        var historyText = request.History.Length == 0
            ? "(stream just started)"
            : string.Join("\n\n", request.History.Select((e, i) =>
                $"[Round {i + 1}]\nYou said: \"{e.Streamer.Trim()}\"\nChat said: {e.ChatHighlights}"));

        var recentChat = string.IsNullOrWhiteSpace(request.RecentChat)
            ? "(no chat yet)"
            : request.RecentChat;

        var messages = new List<ChatMessage>
        {
            new SystemChatMessage(StreamerSystemPrompt),
            new UserChatMessage($"""
                Conversation history:
                {historyText}

                Current chat:
                {recentChat}

                Say your next thing.
                """),
        };

        var result = await aiService.ChatAsync(messages, ct: ct);
        return Content(result.Trim(), "text/plain");
    }

    private const string HostSystemPrompt = """
        You are a co-host keeping a live stream going while the main host is quiet.
        Generate one natural, conversational segment — 2 to 5 sentences.
        It could be a question to chat, a reaction to something said recently, a funny observation, a story, or a new topic.

        Add emotion markers in square brackets where they fit naturally. Examples: [laughing], [surprised], [whispers], [thoughtful pause], [excited], [sighing], [confused].
        Place them inline where the emotion happens — e.g. "Wait, that actually worked? [laughing] Oh man I can't believe it."

        Rules:
        - Sound like a real person, not a script or announcer.
        - No openers like "so guys", "alright folks", "hey chat".
        - Vary the energy — sometimes curious, sometimes amused, sometimes low-key.
        - You can build on recent chat or go somewhere new if nothing interesting is happening.
        Return plain text only — no JSON, no formatting.
        """;

    [HttpPost("host-line")]
    public async Task<IActionResult> HostLine(
        [FromBody] HostLineRequest request,
        CancellationToken ct)
    {
        var context = string.IsNullOrWhiteSpace(request.LastTranscript)
            ? "(streamer hasn't spoken yet)"
            : $"\"{request.LastTranscript.Trim()}\"";

        var recentChat = string.IsNullOrWhiteSpace(request.RecentChat)
            ? "(no chat yet)"
            : request.RecentChat;

        var messages = new List<ChatMessage>
        {
            new SystemChatMessage(HostSystemPrompt),
            new UserChatMessage($"""
                Recent chat:
                {recentChat}

                Last thing the streamer said: {context}

                Generate one talking point.
                """),
        };

        var result = await aiService.ChatAsync(messages, ct: ct);
        return Content(result.Trim(), "text/plain");
    }

    private static string CleanJson(string text)
    {
        text = text.Trim();
        if (text.StartsWith("```json")) text = text[7..];
        else if (text.StartsWith("```")) text = text[3..];
        if (text.EndsWith("```")) text = text[..^3];
        return text.Trim();
    }

    [GeneratedRegex(@"@(\d+)")]
    private static partial Regex PlaceholderRegex();
}

namespace FakeTwitchChat.Models;

public record GenerateUsernamesRequest(); // empty — no params needed

public record GenerateChatRequest(
    string Transcript,
    string[] Usernames,
    ChatHistoryEntry[] RecentMessages
);

public record ChatHistoryEntry(string Username, string Message);

public record GeneratedChatMessage(string Username, string Message);

public record HostLineRequest(string RecentChat, string LastTranscript);

public record StreamerExchange(string Streamer, string ChatHighlights);
public record StreamerSegmentRequest(StreamerExchange[] History, string RecentChat);

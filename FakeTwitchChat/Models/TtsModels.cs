namespace FakeTwitchChat.Models;

public record TtsRequest(string Text, string VoiceId = "ara", string Language = "en");

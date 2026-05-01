using System.Text.Json.Serialization;

namespace FakeTwitchChat.Models;

public record SttWord(
    string Text,
    double Start,
    double End,
    int? Speaker = null
);

public record SttChannel(
    int Index,
    string Text,
    SttWord[] Words
);

public record SttBatchResponse(
    string Text,
    string Language,
    double Duration,
    SttWord[]? Words,
    SttChannel[]? Channels
);

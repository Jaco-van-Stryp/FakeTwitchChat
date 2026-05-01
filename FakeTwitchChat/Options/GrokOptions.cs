using System.ComponentModel.DataAnnotations;

namespace FakeTwitchChat.Options;

public class GrokOptions
{
    public const string Section = "Grok";

    [Required]
    public string ApiKey { get; set; } = string.Empty;
}

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
const languageAliases = { eng: "en", hin: "hi", jpn: "ja", fra: "fr", fre: "fr", deu: "de", ger: "de", spa: "es", ita: "it", por: "pt", rus: "ru", zho: "zh", chi: "zh", kor: "ko", ara: "ar", tam: "ta", tel: "te", ben: "bn" };

export function trackLabel(track, index, kind = "Audio") {
  let language = "";
  if (track.language && track.language !== "und") {
    try { language = languageNames.of(languageAliases[track.language] || track.language) || track.language; } catch { language = track.language; }
  }
  const name = track.title || language || `${kind} ${index + 1}`;
  const title = track.title && language && !track.title.toLowerCase().includes(language.toLowerCase()) ? `${language} (${track.title})` : name;
  const channels = { 1: "Mono", 2: "Stereo", 6: "5.1", 8: "7.1" }[track.channels] || (track.channels ? `${track.channels} channels` : "");
  return `${title} — ${[track.codec?.toUpperCase(), channels].filter(Boolean).join(" ") || "Unknown codec"}${track.forced ? " (forced)" : ""}${track.default ? " (default)" : ""}`;
}

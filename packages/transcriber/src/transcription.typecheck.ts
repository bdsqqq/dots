import { audio, combine, labelSpeaker, render, splitTracks, transcribe, whisperCpp, type Transcript } from "./transcription.ts";

// Checked, never executed: invalid socket connections must not compile.
async function connections(text: Transcript) {
  const model = whisperCpp();
  const file = audio("session.mkv");
  const tracks = await splitTracks(file);
  const direct = await transcribe({ audio: file, model, language: "en" });
  const track = await transcribe({ audio: tracks[0]!, model, language: "pt", vocabulary: ["quokka"] });
  render(combine(direct, labelSpeaker(track, "ana")));
  // @ts-expect-error text is not audio
  await transcribe({ audio: text });
  // @ts-expect-error language is a string, not a socket carrying text
  await transcribe({ audio: file, language: text });
  // @ts-expect-error model is a callable recognition implementation, not a path
  await transcribe({ audio: file, model: "large-v3-turbo" });
  // @ts-expect-error audio must be transcribed before rendering
  render(file);
  // @ts-expect-error cannot combine audio and text sockets
  combine(track, file);
}
void connections;

/**
 * the media vertical: what's playing, over MPRIS (the D-Bus interface media
 * players and browsers expose). MediaProvider.qml reads
 * Quickshell.Services.Mpris into a `MediaReadback` and calls the player; this
 * file never does I/O.
 *
 * every action the views send names its player, so a press never lands on
 * whichever one took over meanwhile. ipc and the launcher may leave it out:
 * that means the player shown when the request is made. a handle hashes the
 * bus name and the provider's per-appearance `gen`, so a player that quit and
 * came back is a different one.
 *
 * titles, artists and player names are other apps' text: `mediaText` cuts and
 * defuses them once, here. album art isn't drawn, and `trackArtUrl` is never read.
 */
import { handlePattern, isRecord, opaqueId } from "./ids.ts";
import type { Call, Face, GlyphAction, Op, Row, Section, Settle, StartError, Vertical } from "./vertical.ts";

export type MediaStatus = "playing" | "paused" | "stopped";
export type MediaReadback = {
  players: readonly {
    /** the provider's token for one appearance of a player, never reused. */
    gen: number;
    /** D-Bus service name. */
    name: string;
    identity: string;
    title: string;
    artist: string;
    status: MediaStatus;
    canPlay: boolean;
    canPause: boolean;
    canGoNext: boolean;
    canGoPrevious: boolean;
    /** Quickshell's `uniqueId`: another number is another track. */
    track: number;
    /** counts jumps back to the start of a track, while a skip waits. */
    restarts: number;
    /** order of events across players: last started playing (0: never), last changed at all. */
    started: number;
    changed: number;
  }[];
  /** the player picked by hand, and when on that same clock. */
  chosen?: { gen: number; at: number } | null;
  /** the player the last request was sent to; 0: none yet. */
  asked?: number;
};

export type Player = {
  id: string;
  gen: number;
  label: string;
  title: string;
  artist: string;
  status: MediaStatus;
  canPlay: boolean;
  canPause: boolean;
  canGoNext: boolean;
  canGoPrevious: boolean;
  track: number;
  restarts: number;
};
export type Media = { players: readonly Player[]; current: Player; chosen: boolean; /** the last request went to another player: its failure isn't about this one. */ elsewhere: boolean };
type Aimed = { player: string };
export type MediaOps = { setPlaying: { player: string; playing: boolean }; next: Aimed; previous: Aimed; selectPlayer: string };

const mediaBusPrefix = "org.mpris.MediaPlayer2.";
/** playerctl's daemon repeats another player as one of its own. */
const mediaProxy = mediaBusPrefix + "playerctld";
const mediaTextMax = 200;

/**
 * another app's text, safe to lay out: one line, at most 200 characters, no
 * direction overrides. a word joiner after "<" keeps Qt's Text from taking a
 * title for markup, whose <img> would load whatever address it names.
 */
export function mediaText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // cut first: a player can send megabytes.
  const line = raw
    .slice(0, mediaTextMax * 4)
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ")
    .trim();
  const cut = line.length > mediaTextMax ? line.slice(0, mediaTextMax - 1).replace(/[\ud800-\udbff]$/, "") + "…" : line;
  return cut.replace(/</g, "<\u2060");
}

const mediaPattern = handlePattern("p");
export const playerId = (name: string, gen: number): string => opaqueId("p", [name, String(gen)]);

type MediaRaw = MediaReadback["players"][number];
/**
 * the one to show. a hand pick holds until another player starts while the
 * picked one isn't playing. else the playing one (of several, the last to
 * start), else the last to change.
 */
function mediaPick(list: readonly MediaRaw[], chosen: MediaReadback["chosen"]): { player: MediaRaw; chosen: boolean } {
  const pick = chosen ? list.find((p) => p.gen === chosen.gen) : undefined;
  if (chosen && pick && (pick.status === "playing" || !list.some((p) => p !== pick && p.started > chosen.at))) return { player: pick, chosen: true };
  const playing = list.filter((p) => p.status === "playing");
  const player = playing.length > 0
    ? playing.reduce((a, b) => (b.started > a.started ? b : a))
    : list.reduce((a, b) => (b.changed > a.changed ? b : a));
  return { player, chosen: false };
}

export function adoptMedia(raw: unknown): { state: Media } | { unavailable: string } | undefined {
  if (!isRecord(raw)) return undefined;
  const r = raw as MediaReadback;
  const list = (Array.isArray(r.players) ? (r.players as MediaRaw[]) : []).filter((p) => isRecord(p) && p.name !== mediaProxy);
  if (list.length === 0) return { unavailable: "Not playing" };
  const seen = (p: MediaRaw): Player => ({
    id: playerId(p.name, p.gen),
    gen: p.gen,
    label: mediaText(p.identity) || mediaText(p.name.slice(mediaBusPrefix.length)) || "Unknown player",
    title: mediaText(p.title),
    artist: mediaText(p.artist),
    status: p.status,
    canPlay: p.canPlay === true,
    canPause: p.canPause === true,
    canGoNext: p.canGoNext === true,
    canGoPrevious: p.canGoPrevious === true,
    track: p.track,
    restarts: p.restarts,
  });
  const picked = mediaPick(list, r.chosen);
  const players = list.map(seen);
  return { state: { players, current: players[list.indexOf(picked.player)]!, chosen: picked.chosen, elsewhere: typeof r.asked === "number" && r.asked > 0 && r.asked !== picked.player.gen } };
}

/** "" names the player shown. */
const mediaFind = (id: string, s: Media): Player | undefined => (id === "" ? s.current : s.players.find((p) => p.id === id));
const mediaAim = (raw: unknown): Aimed | undefined => {
  if (raw === null) return { player: "" };
  return isRecord(raw) && typeof raw["player"] === "string" && mediaPattern.test(raw["player"]) ? { player: raw["player"] } : undefined;
};

type Sent = { id: string; gen: number; playing?: boolean; track: number; restarts: number; status: MediaStatus };
const mediaSent = (p: Player | undefined): Sent | undefined => (p ? { id: p.id, gen: p.gen, track: p.track, restarts: p.restarts, status: p.status } : undefined);

const setPlaying: Op<MediaOps["setPlaying"], Media> = {
  parse(raw) {
    if (typeof raw === "boolean") return { player: "", playing: raw };
    const aim = raw === null ? undefined : mediaAim(raw);
    const playing = isRecord(raw) ? raw["playing"] : undefined;
    return aim && typeof playing === "boolean" ? { player: aim.player, playing } : undefined;
  },
  check(input, s): StartError | undefined {
    const p = mediaFind(input.player, s);
    if (!p) return "stale";
    if ((p.status === "playing") === input.playing) return undefined;
    return (input.playing ? p.canPlay : p.canPause) ? undefined : "denied";
  },
  target(input, s) {
    const sent = mediaSent(mediaFind(input.player, s));
    return sent ? Object.assign(sent, { playing: input.playing }) : undefined;
  },
  noop: (input, s) => (mediaFind(input.player, s)?.status === "playing") === input.playing,
  settle(input, s, r): Settle {
    const p = s.players.find((x) => x.id === (r.target as Sent | undefined)?.id);
    if (!p) return { failed: "disappeared" };
    return (p.status === "playing") === input.playing ? "applied" : "pending";
  },
  timeoutMs: 3000,
};

/**
 * applied on another track, on the same one from its start ("previous" a few
 * seconds in, or one song on repeat), or on a stop ("next" on the last track).
 */
const mediaSkip = (can: (p: Player) => boolean): Op<Aimed, Media> => ({
  parse: mediaAim,
  check(input, s): StartError | undefined {
    const p = mediaFind(input.player, s);
    if (!p) return "stale";
    return can(p) ? undefined : "denied";
  },
  target: (input, s) => mediaSent(mediaFind(input.player, s)),
  settle(_, s, r): Settle {
    const sent = r.target as Sent | undefined;
    const p = s.players.find((x) => x.id === sent?.id);
    if (!sent || !p) return { failed: "disappeared" };
    return p.track !== sent.track || p.restarts !== sent.restarts || (p.status === "stopped" && sent.status !== "stopped") ? "applied" : "pending";
  },
  timeoutMs: 5000,
});

const selectPlayer: Op<string, Media> = {
  parse: (raw) => (typeof raw === "string" && mediaPattern.test(raw) ? raw : undefined),
  check: (id, s): StartError | undefined => (s.players.some((p) => p.id === id) ? undefined : "stale"),
  target: (id, s) => mediaSent(mediaFind(id, s)),
  noop: (id, s) => s.chosen && s.current.id === id,
  settle: (id, s): Settle => (s.current.id === id ? "applied" : s.players.some((p) => p.id === id) ? "pending" : { failed: "disappeared" }),
  timeoutMs: 3000,
};

const mediaCall = <K extends keyof MediaOps>(op: K, input: MediaOps[K]): Call<MediaOps> => ({ op, input }) as Call<MediaOps>;
const mediaWord = (p: Player): string => (p.status === "playing" ? "Playing" : p.status === "paused" ? "Paused" : "Not playing");

const mediaStep = (id: string, title: string, icon: "play.fill" | "pause.fill" | "forward.fill" | "backward.fill", keywords: readonly string[], op: string, input: string) =>
  ({ id, kind: "run", title, icon, tags: ["sound"], keywords, steps: [["qs", "ipc", "call", "controls", "invoke", "media", op, input]] }) as const;

export const media = {
  id: "media",
  title: "Now Playing",
  symbol: "music.note",
  keywords: ["media", "music", "song", "track", "player", "play", "pause", "video", "podcast"],
  supports: ["disc", "pill", "member", "card"],
  ops: { setPlaying, next: mediaSkip((p) => p.canGoNext), previous: mediaSkip((p) => p.canGoPrevious), selectPlayer },
  adopt: adoptMedia,
  publish: (s: Media) => ({
    current: s.current.id,
    title: s.current.title,
    artist: s.current.artist,
    playing: s.current.status === "playing",
    players: s.players.map((p) => ({ id: p.id, label: p.label, status: p.status })),
  }),
  face(s: Media): Face {
    const p = s.current;
    const face: Face = { symbol: "music.note", summary: p.artist || (p.title ? p.label : mediaWord(p)) };
    // playing with no title (a call, a web page): say which app it is.
    if (p.title || p.status !== "stopped") face.title = p.title || p.label;
    return face;
  },
  toggle: (s: Media) => ({ on: s.current.status === "playing", change: (next: boolean) => mediaCall("setPlaying", { player: s.current.id, playing: next }) }),
  actions(s: Media): readonly GlyphAction<MediaOps>[] {
    const p = s.current;
    const playing = p.status === "playing";
    return [
      { key: "previous", label: "Previous track", symbol: "backward.fill", disabled: !p.canGoPrevious, action: mediaCall("previous", { player: p.id }) },
      { key: "play", label: playing ? "Pause" : "Play", symbol: playing ? "pause.fill" : "play.fill", disabled: !(playing ? p.canPause : p.canPlay), action: mediaCall("setPlaying", { player: p.id, playing: !playing }) },
      { key: "next", label: "Next track", symbol: "forward.fill", disabled: !p.canGoNext, action: mediaCall("next", { player: p.id }) },
    ];
  },
  explain(op: string, reason: string, s: Media | undefined): string | undefined {
    if (reason === "denied" && op === "setPlaying") return s && s.current.status === "playing" ? "this player can't pause" : "nothing to play";
    if (reason === "denied") return "no track to skip to";
    if ((reason === "timeout" || reason === "disappeared") && s && s.elsewhere) return "";
    if (reason === "timeout") return "no answer · tap to retry";
    if (reason === "stale" || reason === "disappeared") return "player closed";
    return undefined;
  },
  choices: (s: Media) => s.players.map((p) => ({ id: p.id, title: p.label, current: p.id === s.current.id })),
  commands: [
    mediaStep("media-play", "play", "play.fill", ["music", "media", "resume", "unpause"], "setPlaying", "true"),
    mediaStep("media-pause", "pause", "pause.fill", ["music", "media", "stop"], "setPlaying", "false"),
    mediaStep("media-next", "next track", "forward.fill", ["music", "media", "skip", "song"], "next", ""),
    mediaStep("media-previous", "previous track", "backward.fill", ["music", "media", "back", "song"], "previous", ""),
    {
      id: "media-player",
      kind: "choose",
      title: "media player",
      icon: "music.note",
      tags: ["sound"],
      keywords: ["now playing", "music", "source"],
      source: { provider: "vertical:media" },
      steps: [["qs", "ipc", "call", "controls", "invoke", "media", "selectPlayer", '"{id}"']],
    },
  ],
  sections(s: Media, _view: "detail" | "settings"): readonly Section<MediaOps>[] {
    const p = s.current;
    const track: Row<MediaOps>[] = [{ key: "track", kind: "status", label: p.title || mediaWord(p), detail: p.artist }];
    if (p.canGoPrevious) track.push({ key: "previous", kind: "button", label: "Previous track", action: mediaCall("previous", { player: p.id }) });
    if (p.canGoNext) track.push({ key: "next", kind: "button", label: "Next track", action: mediaCall("next", { player: p.id }) });
    return [
      { title: p.label, rows: track },
      { title: "Players", rows: s.players.map((x) => ({ key: x.id, kind: "choice", label: x.label, detail: mediaWord(x), checked: x.id === p.id, action: mediaCall("selectPlayer", x.id) })) },
    ];
  },
} satisfies Vertical<Media, MediaOps>;

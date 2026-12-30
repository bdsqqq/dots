/**
 * the system actions the launcher knows. one entry can sit under several tags
 * so it's findable from whichever word comes to mind ("output device" lives
 * under sound, system and bluetooth). keywords match like the title but rank
 * below it; tags rank below keywords.
 *
 * add an action here, not in qml; a control center vertical's own actions
 * live in its definition instead (../verticals/commands.ts). every binary used must be on quickshell's
 * PATH (see ../package.nix).
 *
 * what a control can do is asked of that control, as a plain-data call: its
 * checks, its readback, its failures. launcher.test.ts lists the few that run
 * something themselves, and why.
 */
import type { Choice, Command, OpCall } from "./results.ts";
import type { SymbolName } from "../symbols/names.ts";
import { verticalCommands } from "../verticals/commands.ts";

const ask = (vertical: string, op: string, input: unknown): OpCall => ({ vertical, op, input });
/** a radio's on/off; "off" gets the slashed symbol, so the two never look alike. */
function onOff(vertical: "wifi" | "bluetooth", on: SymbolName, off: SymbolName): readonly Choice[] {
  return [
    { id: "on", title: "on", icon: on, call: ask(vertical, "setEnabled", true) },
    { id: "off", title: "off", icon: off, call: ask(vertical, "setEnabled", false) },
  ];
}
/** "main": the external in use, else the panel. */
const turnTo = (transform: string): OpCall => ask("displays", "setTransform", { output: "main", transform });
const levels = [10, 25, 50, 75, 100] as const;

export const commands: readonly Command[] = [
  {
    id: "volume",
    kind: "percent",
    title: "volume",
    icon: "speaker.wave.3.fill",
    tags: ["sound", "system"],
    keywords: ["audio", "loudness"],
    min: 0,
    max: 100,
    presets: levels,
    // setting a volume means wanting to hear it.
    steps: [ask("sound", "setVolume", { unmute: true })],
  },
  {
    id: "mute",
    kind: "run",
    title: "mute or unmute",
    icon: "speaker.slash.fill",
    tags: ["sound"],
    keywords: ["audio", "silence"],
    steps: [ask("sound", "setMuted", "toggle")],
  },
  {
    id: "output-device",
    kind: "choose",
    title: "output device",
    icon: "airplay.audio",
    tags: ["sound", "system", "bluetooth"],
    keywords: ["audio output", "speakers", "headphones"],
    source: { provider: "vertical:sound" },
    steps: [],
  },
  {
    id: "brightness",
    kind: "percent",
    title: "brightness",
    icon: "sun.max.fill",
    tags: ["display", "system"],
    keywords: ["screen", "backlight"],
    // the primary display, as the control center's tile; the operation keeps the built-in's floor.
    min: 0,
    max: 100,
    presets: levels,
    steps: [ask("displays", "setBrightness", { output: "primary" })],
  },
  // displays go through the displays vertical (verticals/displays.ts), so the launcher gets the same checks as the control center: the
  // last enabled output is never turned off, and a rotation or the panel
  // going off opens the 15 s "keep this setting?" prompt.
  // turning the panel on never asks; off (and the swap, which turns it off
  // when it's on) asks first, like log out: the screen goes dark. touching
  // the dark panel turns it back on (DisplaysProvider's tap-to-wake).
  {
    id: "builtin-display-on",
    kind: "run",
    title: "turn on built-in display",
    icon: "display",
    tags: ["display"],
    keywords: ["screen", "panel", "monitor", "turn on screen", "built-in display on"],
    steps: [{ vertical: "displays", op: "setEnabled", input: { output: "builtin", on: true } }],
  },
  {
    id: "builtin-display-off",
    kind: "confirm",
    title: "turn off built-in display",
    icon: "display",
    tags: ["display"],
    keywords: ["screen", "panel", "monitor", "turn off screen", "built-in display off"],
    confirm: "turn off built-in display now · touch it to turn it back on",
    steps: [{ vertical: "displays", op: "setEnabled", input: { output: "builtin", on: false } }],
  },
  {
    id: "swap-displays",
    kind: "confirm",
    title: "swap displays",
    icon: "arrow.left.arrow.right",
    tags: ["display"],
    keywords: ["external monitor", "switch screen", "monitor only", "tv"],
    confirm: "swap displays now · may turn the built-in off",
    steps: [{ vertical: "displays", op: "swap", input: null }],
  },
  {
    id: "rotate-display",
    kind: "choose",
    title: "rotate display",
    icon: "rotate.right.fill",
    tags: ["display"],
    keywords: ["orientation", "portrait", "landscape", "monitor"],
    source: {
      options: [
        { id: "normal", title: "landscape (0°)", call: turnTo("normal") },
        { id: "90", title: "portrait (90°)", call: turnTo("90") },
        { id: "180", title: "flipped (180°)", call: turnTo("180") },
        { id: "270", title: "portrait (270°)", call: turnTo("270") },
      ],
    },
    steps: [],
  },
  {
    // every screen to sleep; niri wakes them on any touch or key.
    id: "screen-off",
    kind: "confirm",
    title: "turn off screen",
    icon: "display",
    tags: ["display", "power"],
    keywords: ["sleep display", "screen off", "blank", "dpms", "power off monitors"],
    confirm: "turn off screen now · touch or press a key to wake",
    steps: [{ vertical: "displays", op: "sleep", input: null }],
  },
  {
    // games (gamescope, steam) to the primary display (verticals/displays.ts primaryOf).
    id: "games-to-primary",
    kind: "run",
    title: "move games to primary display",
    icon: "display",
    tags: ["display"],
    keywords: ["game", "steam", "gamescope", "monitor", "primary"],
    steps: [{ vertical: "displays", op: "sendGames", input: { output: "primary" } }],
  },
  {
    id: "display-settings",
    kind: "run",
    title: "displays",
    icon: "display.2",
    tags: ["display"],
    keywords: ["monitors", "external", "resolution", "scale", "refresh rate"],
    steps: [["qs", "ipc", "call", "controls", "detail", "displays"]],
  },
  {
    id: "power-profile",
    kind: "choose",
    title: "power profile",
    icon: "battery.100percent",
    tags: ["power", "system"],
    keywords: ["performance", "battery saver"],
    source: {
      options: [
        { id: "power-saver", title: "power saver", icon: "leaf.fill", call: ask("battery", "setMode", "power-saver") },
        { id: "balanced", title: "balanced", icon: "gauge.with.dots.needle.50percent", call: ask("battery", "setMode", "balanced") },
        { id: "performance", title: "performance", icon: "bolt.fill", call: ask("battery", "setMode", "performance") },
      ],
    },
    steps: [],
  },
  {
    id: "wifi",
    kind: "choose",
    title: "wi-fi",
    icon: "wifi",
    tags: ["network", "system"],
    keywords: ["wifi", "wireless", "internet"],
    source: { options: onOff("wifi", "wifi", "wifi.slash") },
    steps: [],
  },
  {
    id: "bluetooth-power",
    kind: "choose",
    title: "bluetooth",
    icon: "bluetooth",
    tags: ["bluetooth", "system"],
    keywords: ["bt"],
    source: { options: onOff("bluetooth", "bluetooth", "bluetooth.slash") },
    steps: [],
  },
  {
    id: "theme",
    kind: "run",
    title: "toggle light/dark theme",
    icon: "paintpalette.fill",
    tags: ["display", "shell"],
    keywords: ["dark mode", "light mode", "appearance"],
    steps: [["toggle-theme"]],
  },
  {
    id: "bar",
    kind: "run",
    title: "show or hide bar",
    icon: "inset.filled.topthird.rectangle",
    tags: ["shell"],
    keywords: ["panel", "status bar"],
    steps: [["qs", "ipc", "call", "bar", "toggle"]],
  },
  {
    id: "suspend",
    kind: "run",
    title: "sleep",
    icon: "moon.fill",
    tags: ["power"],
    keywords: ["suspend"],
    steps: [["systemctl", "suspend"]],
  },
  {
    id: "logout",
    kind: "confirm",
    title: "log out",
    icon: "power.circle.fill",
    tags: ["power"],
    keywords: ["logout", "sign out", "exit session", "quit niri"],
    confirm: "log out now",
    // ends the niri session; greetd shows the login again.
    steps: [["niri", "msg", "action", "quit", "--skip-confirmation"]],
  },
  {
    id: "reboot",
    kind: "confirm",
    title: "restart",
    icon: "arrow.trianglehead.2.clockwise.rotate.90.circle.fill",
    tags: ["power"],
    keywords: ["reboot"],
    confirm: "restart now",
    steps: [["systemctl", "reboot"]],
  },
  {
    id: "poweroff",
    kind: "confirm",
    title: "shut down",
    icon: "power.circle.fill",
    tags: ["power"],
    keywords: ["power off", "turn off"],
    confirm: "shut down now",
    steps: [["systemctl", "poweroff"]],
  },
  ...verticalCommands,
];

# media-download

Raycast script command for grabbing media by URL. `download-media.sh` tries
yt-dlp, then gallery-dl. It reads cookies from
`/run/secrets/cookies` (`modules/media-cookies`) when present.

Raycast runs it through the stub in `scripts/`, which carries its `@raycast` header.

YouTube notes and transcripts: the [clipping-youtube-videos](../agents/skills/clipping-youtube-videos/SKILL.md) skill.

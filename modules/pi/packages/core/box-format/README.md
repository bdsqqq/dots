# tool rows

how tool calls look in the transcript. `windowedResult` in [index.ts](index.ts)
is the shared result renderer; `windowedText` cuts web results the same way, but
wraps the text whole so colors and links can span lines.

1. **the shell owns the chrome.** ` ●` pulses while pending, `✓` / `✕` once
   settled, `│` rail, one `╰────` footer, no background boxes.
   ([patch](../../../patches/pi-coding-agent-1.11.0.patch), `tool-execution.js`)
2. **renderers give content only.** the call row is the bold tool name plus a
   dim argument, cut at 70 characters in `web_search` and `code_review` and 80 in
   the other sub-agents, then `[queries]` or `(1 file)` in muted ([sub-agents](../sub-agent-render/index.ts),
   [github](../../extensions/github/index.ts)). exceptions: bash shows
   `$ command`, skill shows `using <name> skill`, and the `read_web_page`
   argument keeps the title color.
3. **collapsed output keeps both ends.** 3 wrapped rows of head, 5 of tail,
   `· ··· N more lines` between; ctrl+o shows all. a blank or whitespace-only
   line is one blank row, and CRLF is one line break. a lone CR at the very end
   counts as a cut-off CRLF only when the text has another CRLF; otherwise it
   keeps a blank row, so one line of CRLF output from bash does too: it looks the
   same as a progress line. covers bash, github, skill, `web_search` and
   `read_web_page`. ([index.ts](index.ts))
4. **rows never exceed the width**, down to 20 columns.
   ([rule tests](tool-rows.test.ts))
5. **links are OSC 8**, through `osc8Link`. ([index.ts](index.ts))
6. **`read_github` files get a `12 │` line-number gutter.** the other github
   tools get none: they print no line numbers, and `search_github` fragments
   come from an API that gives none. `read` keeps pi's native view. ([github](../../extensions/github/index.ts))
7. **bash shows a compound command as a tree**, `├ $` / `╰ $`, when collapsed
   and in full when expanded. the result never repeats the command: output that
   starts with `$ ` loses everything up to its first blank line, or the whole
   command if that contains one. timed-out output has no command in it and stays
   whole. ([bash](../../extensions/bash/index.ts))
8. **sub-agents lead with the failure reason, then the answer**, at 8 rows
   collapsed and 26 expanded. successful child calls show while running or
   expanded; failed ones always, and they get the 3 / 12 call rows first. the
   rest become `… N calls omitted (M failed)`. the `/tool-output` hint appears only
   when something is cut or hidden. no usage footer.
   `code_review` adds a summary line above the answer when the output has
   parseable comments.
   ([sub-agent-render](../sub-agent-render/index.ts))
9. **empty output says `(no output)`** in bash, sub-agents and the shell
   fallback. `windowedResult` says it only when there is no text part; an empty
   string is still a blank row. ([index.ts](index.ts))

## checking

from `modules/pi`:

```sh
pnpm exec vitest run packages/core/box-format/tool-rows.test.ts
```

each rule has one `describe`, checked over generated tool calls, so a failure
names the rule, tool, state and width. a test named `(today)` pins a known
difference from a rule: change it together with the behavior.

not covered, because no test runs pi in a terminal: a real ctrl+o keypress,
reflow on resize in tmux, and `/tool-output` end to end.

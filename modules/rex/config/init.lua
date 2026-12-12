-- Rex matches unshifted keys; these are cmd+| and cmd+_ on a US layout.
rex.bind("cmd+shift+[Backslash]", "pane.split", { direction = "right" })
rex.bind("cmd+shift+-", "pane.split", { direction = "down" })

rex.bind("cmd+k", "client.palette.toggle")
rex.bind("cmd+;", "client.sidebar.toggle")
rex.bind("cmd+9", "client.tab.goto", { index = -1 })

rex.bind("alt+cmd+left", "pane.focus.left")
rex.bind("alt+cmd+down", "pane.focus.down")
rex.bind("alt+cmd+up", "pane.focus.up")
rex.bind("alt+cmd+right", "pane.focus.right")

-- pi reports `pi --session <id>` over OSC 7577 (pi >= 1.7). rex only runs a
-- reported command a rule trusts; add one rule per flag combination used.
local function trust_pi(name, ...)
	rex.set("resume.trust.pi_" .. name, { command = { "pi", ... } })
end

trust_pi("plain", "--session", rex.match.uuid)

-- linux fleet. declared here so every mac that links this file sees them;
-- `rex hosts add` entries are per-home and were never tracked.
local function linux_host(label)
	rex.host({
		label = label,
		endpoints = { "https://bdsqqq@" .. label .. ".tail1543a7.ts.net:7297" },
	})
end

for _, label in ipairs({ "htz-lab", "htz-relay", "htz-xfs-lab", "lgo-z2e" }) do
	linux_host(label)
end

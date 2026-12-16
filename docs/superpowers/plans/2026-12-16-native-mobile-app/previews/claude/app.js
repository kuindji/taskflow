/* Lanes preview. Static mock data; every color comes from window.TASKFLOW_THEMES. */
(function () {
    "use strict";

    // ---------- Data ----------

    const machines = [
        { id: "studio", name: "studio-mac", host: "studio-mac.tail4c21.ts.net", note: "Connected" },
        { id: "build", name: "build-linux", host: "build-linux.tail4c21.ts.net", note: "Last connected 2 days ago" },
    ];

    const sessions = {
        s1: { agent: "Claude", mode: "sdk", status: "working", title: "Saved machines list", where: "TSK-11 Mobile companion" },
        s2: {
            agent: "Codex",
            mode: "sdk",
            status: "attention",
            request: "approval",
            title: "Review the pairing flow",
            where: "TSK-11 Mobile companion",
            cmd: "bun run lint packages/mobile",
            why: "Check the new connection screen against the repo's oxlint rules.",
        },
        s3: { agent: "Pi", mode: "cli", status: "working", title: "Terminal", where: "Fix FSEvents hang on wake" },
        s4: { agent: "Claude", mode: "sdk", status: "attention", request: "plan", title: "Release notes for v0.18", where: "taskflow" },
        s5: { agent: "Codex", mode: "sdk", status: "initializing", title: "Plan review", where: "Sol review of the plan" },
        s6: {
            agent: "OpenCode",
            mode: "sdk",
            status: "attention",
            request: "question",
            title: "Token refresh",
            where: "Gmail OAuth refresh",
        },
        s7: { agent: "Kimi", mode: "sdk", status: "interrupted", title: "Icon fit pass", where: "Pen icon fit" },
        s8: { agent: "Antigravity", mode: "sdk", status: "attention", title: "Retry backoff", where: "Gmail OAuth refresh" },
    };

    const projects = [
        {
            id: "taskflow",
            name: "taskflow",
            tasks: [
                {
                    id: "t1",
                    title: "TSK-11 Mobile companion",
                    branch: "task/mobile-companion-app-plan",
                    behind: 2,
                    plus: 312,
                    minus: 40,
                    sessions: ["s1", "s2"],
                    subtasks: [{ id: "t1a", title: "Sol review of the plan", sessions: ["s5"] }],
                },
                { id: "t2", title: "Fix FSEvents hang on wake", branch: "task/fsevents-hang", behind: 0, plus: 48, minus: 12, sessions: ["s3"] },
                { id: "t3", title: "Oxlint follow-ups", sessions: [] },
            ],
            sessions: ["s4"],
        },
        {
            id: "mailtray",
            name: "mailtray",
            tasks: [
                { id: "t4", title: "Gmail OAuth refresh", branch: "task/oauth-refresh", behind: 0, plus: 20, minus: 3, sessions: ["s6", "s8"] },
                { id: "t6", title: "Archive search", branch: "task/archive-search", failed: true, sessions: [] },
            ],
            sessions: [],
        },
        {
            id: "pen",
            name: "pen-icons",
            tasks: [{ id: "t5", title: "Pen icon fit", branch: "task/pen-icon-fit", behind: 5, plus: 0, minus: 0, sessions: ["s7"] }],
            sessions: [],
        },
    ];

    const agents = [
        { id: "Claude", glyph: "C", note: "Claude Agent SDK" },
        { id: "Codex", glyph: "X", note: "codex app-server" },
        { id: "OpenCode", glyph: "O", note: "opencode acp" },
        { id: "Kimi", glyph: "K", note: "kimi acp" },
        { id: "Antigravity", glyph: "A", note: "agy acp" },
        { id: "Pi", glyph: "π", note: "Terminal only", disabled: true },
    ];

    // ---------- State ----------

    const state = {
        conn: "connected",
        phoneStack: [{ screen: "overview" }],
        phoneSheet: null,
        padSelection: { screen: "session", id: "s1" },
        resolved: new Set(),
        worklogOpen: new Set(["s1-b"]),
        answers: {},
        stopping: null,
        newSessionAgent: "Claude",
        newTask: { project: "taskflow", worktree: true, startAgent: true },
        pairManual: false,
    };

    const $ = (sel, root) => (root || document).querySelector(sel);
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

    // ---------- Themes ----------

    function applyTheme(id) {
        const theme = window.TASKFLOW_THEMES.find((t) => t.id === id) || window.TASKFLOW_THEMES[0];
        for (const [k, v] of Object.entries(theme.css)) document.documentElement.style.setProperty(k, v);
    }

    function initThemes() {
        const select = $("#theme");
        for (const t of window.TASKFLOW_THEMES) {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = t.name;
            select.appendChild(opt);
        }
        select.value = "catppuccin-mocha";
        applyTheme(select.value);
        select.addEventListener("change", () => applyTheme(select.value));
    }

    // ---------- Status helpers ----------

    function effectiveStatus(id) {
        const s = sessions[id];
        if (state.resolved.has(id) && s.status === "attention") return "working";
        return s.status;
    }

    function nodeClass(id) {
        const s = sessions[id];
        if (s.mode === "cli") return "cli";
        return effectiveStatus(id);
    }

    function statusLabel(id) {
        const s = sessions[id];
        const st = effectiveStatus(id);
        if (s.mode === "cli") return "in a terminal";
        if (st === "working") return "working";
        if (st === "initializing") return "starting";
        if (st === "interrupted") return "interrupted";
        if (s.request === "approval") return "needs approval";
        if (s.request === "question") return "has a question";
        if (s.request === "plan") return "plan ready";
        return "your turn";
    }

    function waitingIds() {
        return Object.keys(sessions).filter((id) => effectiveStatus(id) === "attention" && sessions[id].request);
    }

    // ---------- Lanes (overview) ----------

    function gutter(g) {
        let html = '<span class="gutter">';
        if (g.trunk) html += `<span class="g-trunk${g.trunk === "ends" ? " ends" : ""}"></span>`;
        const tone = g.tone ? ` tone-${g.tone}` : "";
        const subTone = g.subTone ? ` tone-${g.subTone}` : "";
        if (g.lane) html += `<span class="g-lane${g.lane === "starts" ? " starts" : g.lane === "ends" ? " ends" : ""}${tone}"></span>`;
        if (g.sublane) html += `<span class="g-lane${g.sublane === "ends" ? " ends" : ""}${subTone}" style="left:52px"></span>`;
        if (g.branch) html += `<span class="g-branch${tone}"></span>`;
        if (g.sub) html += `<span class="g-sub${subTone}"></span>`;
        if (g.node) html += `<span class="node ${g.node} at-${g.at}"></span>`;
        return html + "</span>";
    }

    function gitLine(t) {
        if (t.failed) return '<span class="failed">Worktree setup failed</span>';
        if (!t.branch) return '<span>No worktree, runs in the project folder</span>';
        let html = `<span class="code">${esc(t.branch)}</span>`;
        if (t.behind) html += `<span class="behind">${t.behind} behind</span>`;
        if (t.plus || t.minus) html += `<span><span class="plus">+${t.plus}</span> <span class="minus">−${t.minus}</span></span>`;
        else html += "<span>clean</span>";
        return html;
    }

    function sessionRowHtml(id, g, device, selected, indent) {
        const s = sessions[id];
        const st = effectiveStatus(id);
        const cls = st === "attention" ? "attention" : st === "working" && s.mode !== "cli" ? "working" : st === "interrupted" ? "interrupted" : "";
        const style = indent ? ` style="padding-left:${indent}px"` : "";
        return `<button class="row session-row${selected ? " selected" : ""}" data-action="open-session" data-id="${id}" data-device="${device}"${style}>
            ${gutter(g)}
            <span class="row-body"><span class="agent">${esc(s.agent)}</span><span class="state ${cls}">${statusLabel(id)}</span>
            <span class="row-end">${esc(s.title)}</span></span>
        </button>`;
    }

    // A lane takes the color of its most urgent SDK session: waiting beats working.
    function toneOf(ids) {
        const live = ids.filter((id) => sessions[id].mode !== "cli").map(effectiveStatus);
        if (live.includes("attention")) return "attention";
        if (live.includes("working")) return "working";
        return "";
    }

    function taskTone(t) {
        return toneOf([...t.sessions, ...(t.subtasks || []).flatMap((st) => st.sessions)]);
    }

    function projectHtml(p, device, sel) {
        // Build the row list first, so the last row can end the trunk.
        const rows = [];
        p.tasks.forEach((t) => {
            const hasLane = Boolean(t.branch);
            const children = [];
            t.sessions.forEach((sid) => children.push({ kind: "session", id: sid, level: hasLane ? "lane" : "trunk" }));
            (t.subtasks || []).forEach((st) => {
                children.push({ kind: "subtask", task: st });
                st.sessions.forEach((sid) => children.push({ kind: "session", id: sid, level: "sub", sub: st }));
            });
            rows.push({ kind: "task", task: t, hasLane, childCount: children.length });
            children.forEach((c, i) => rows.push({ ...c, parent: t, hasLane, lastInTask: i === children.length - 1 }));
        });
        p.sessions.forEach((sid) => rows.push({ kind: "session", id: sid, level: "trunk", projectLevel: true }));

        let html = `<div class="project"><div class="project-name"><span class="trunk-cap"></span>${esc(p.name)}</div>`;
        rows.forEach((r, i) => {
            const last = i === rows.length - 1;
            const trunk = last ? "ends" : "full";
            if (r.kind === "task") {
                const t = r.task;
                const g = { trunk, tone: taskTone(t) };
                if (r.hasLane) {
                    g.branch = true;
                    if (r.childCount > 0) g.lane = "starts";
                }
                const selected = sel && sel.screen === "task" && sel.id === t.id;
                html += `<button class="row task-row${selected ? " selected" : ""}" data-action="open-task" data-id="${t.id}" data-device="${device}">
                    ${gutter(g)}
                    <span class="row-body"><span class="task-title">${esc(t.title)}</span><span class="git">${gitLine(t)}</span></span>
                </button>`;
            } else if (r.kind === "subtask") {
                const g = { trunk, lane: "full", sub: true, tone: taskTone(r.parent), subTone: toneOf(r.task.sessions) };
                html += `<button class="row subtask-row" data-action="open-task" data-id="${r.task.id}" data-device="${device}" style="padding-left:70px">
                    ${gutter(g)}
                    <span class="row-body"><span class="task-title">${esc(r.task.title)}</span></span>
                </button>`;
            } else {
                const g = { trunk, tone: r.parent ? taskTone(r.parent) : "", subTone: r.sub ? toneOf(r.sub.sessions) : "" };
                if (r.level === "lane") {
                    g.lane = r.lastInTask ? "ends" : "full";
                    g.node = nodeClass(r.id);
                    g.at = "lane";
                } else if (r.level === "sub") {
                    g.lane = r.lastInTask ? "ends" : "full";
                    g.sublane = r.lastInTask ? "ends" : "full";
                    g.node = nodeClass(r.id);
                    g.at = "sub";
                } else {
                    g.node = nodeClass(r.id);
                    g.at = "trunk";
                    if (last) g.trunk = "ends";
                }
                const selected = sel && sel.screen === "session" && sel.id === r.id;
                html += sessionRowHtml(r.id, g, device, selected, r.level === "sub" ? 70 : 0);
            }
        });
        return html + "</div>";
    }

    function waitingStripHtml(device) {
        const ids = waitingIds();
        if (!ids.length) return "";
        // Approvals get their buttons right here; anything that needs reading opens the session.
        let html = `<section class="waiting" aria-label="Waiting for you"><div class="waiting-title">Waiting for you</div>`;
        for (const id of ids) {
            const s = sessions[id];
            if (s.request === "approval") {
                html += `<div class="waiting-item"><div class="waiting-who">${esc(s.agent)} in ${esc(s.where)}</div>
                    <div class="waiting-what">Run <code>${esc(s.cmd)}</code>?</div>
                    <div class="waiting-actions"><button class="btn" data-action="resolve" data-id="${id}">Deny</button><button class="btn primary" data-action="resolve" data-id="${id}">Allow</button></div></div>`;
            } else {
                const what = s.request === "question" ? "Asked which store should hold the token" : "Proposed a 4-step plan";
                html += `<button class="waiting-link" data-action="open-session" data-id="${id}" data-device="${device}">
                    <span><span class="waiting-who">${esc(s.agent)} in ${esc(s.where)}</span><span class="waiting-what" style="display:block">${what}</span></span>${icons.chev}</button>`;
            }
        }
        return html + "</section>";
    }

    function machineHeadHtml(device) {
        const off = state.conn !== "connected";
        const sub = state.conn === "connected" ? "Connected over Tailscale" : state.conn === "unreachable" ? "Can't reach this machine" : "This iPhone was removed";
        return `<div class="machine-head">
            <button class="machine-name" data-action="machines" data-device="${device}" aria-label="Switch machine">
                <strong>studio-mac</strong><span><span class="conn-dot${off ? " off" : ""}"></span>${sub}</span>
            </button>
            <div class="head-actions">
                <button class="icon-btn" data-action="sheet-task" data-device="${device}" aria-label="New task">${icons.plus}</button>
                <button class="icon-btn" data-action="machines" data-device="${device}" aria-label="Machines">${icons.machines}</button>
            </div>
        </div>`;
    }

    function overviewHtml(device, sel) {
        let html = machineHeadHtml(device);
        html += '<div class="scroll">';
        if (state.conn === "unreachable") {
            html += `<div class="notice"><strong>Can't reach studio-mac</strong>Check that Tailscale is connected on this ${device === "pad" ? "iPad" : "iPhone"} and that studio-mac is awake. Showing what was here a minute ago.
                <div><button class="btn" data-action="retry">Try again</button></div></div>`;
        }
        html += `<div class="${state.conn === "unreachable" ? "offline-cover" : ""}">`;
        if (state.conn === "connected") html += waitingStripHtml(device);
        for (const p of projects) html += projectHtml(p, device, sel);
        html += `<div class="fineprint">Archived tasks are on the Mac. <button class="text-btn" style="font-size:13px;min-height:32px;padding:0">Show archived</button></div>`;
        html += "</div></div>";
        return html;
    }

    // ---------- Task screen ----------

    function findTask(id) {
        for (const p of projects)
            for (const t of p.tasks) {
                if (t.id === id) return { task: t, project: p };
                for (const st of t.subtasks || []) if (st.id === id) return { task: st, project: p, parent: t };
            }
        return null;
    }

    function taskHtml(id, device) {
        const { task: t, project: p, parent } = findTask(id);
        let html = "";
        if (device === "phone")
            html += `<div class="navbar"><button class="text-btn" data-action="back" data-device="phone">${icons.back}studio-mac</button><span class="navbar-title"></span><span style="width:44px"></span></div>`;
        else html += '<div class="navbar"></div>';
        html += '<div class="scroll">';
        html += `<div class="task-head"><div class="project-of">${esc(p.name)}${parent ? " / " + esc(parent.title) : ""}</div><h1>${esc(t.title)}</h1></div>`;
        if (t.failed) {
            html += `<div class="banner-strip bad"><div><strong>Worktree setup failed.</strong> <span class="code" style="font-size:13px">git worktree add</span> said the branch is already checked out somewhere else.</div>
                <div class="row-actions"><button class="btn">Use the main checkout</button></div></div>`;
        } else if (t.branch) {
            html += `<div class="worktree-card"><div class="code">${esc(t.branch)}</div>
                <div class="wt-stats"><div><small>Behind main</small>${t.behind}</div><div><small>Changes</small><span class="plus">+${t.plus}</span> <span class="minus">−${t.minus}</span></div></div></div>`;
        } else {
            html += `<div class="fineprint" style="padding-top:0">No worktree. Sessions run in the ${esc(p.name)} folder.</div>`;
        }
        html += '<div class="section-title">Sessions</div><div class="project" style="padding-top:0">';
        const ids = t.sessions;
        if (!ids.length) html += '<div class="fineprint">No sessions yet.</div>';
        ids.forEach((sid, i) => {
            const g = { lane: i === ids.length - 1 ? "ends" : "full", node: nodeClass(sid), at: "lane", tone: taskTone(t) };
            html += sessionRowHtml(sid, g, device, false);
        });
        html += `</div><div style="padding:6px 16px"><button class="btn primary grow" style="width:100%" data-action="sheet-session" data-device="${device}">New session</button></div>`;
        html += "</div>";
        return html;
    }

    // ---------- Session screen ----------

    function worklog(key, summary, items, extra) {
        const open = state.worklogOpen.has(key);
        return `<div class="worklog${open ? " open" : ""}">
            <button class="worklog-toggle" data-action="toggle-log" data-key="${key}" aria-expanded="${open}">${icons.chev}${summary}</button>
            <div class="worklog-items">${items}${extra || ""}</div></div>`;
    }

    const wl = (kind, text) => `<div class="wl"><span class="wl-kind">${kind}</span><span class="code">${esc(text)}</span></div>`;

    function feedS1() {
        return `<div class="msg-user">Wire the saved machines list into the connection screen. Tokens go in the Keychain, never in AsyncStorage.</div>
        <div class="msg-agent"><p>I'll keep the list in <code>expo-secure-store</code> and only the last-used id in preferences.</p></div>
        ${worklog("s1-a", "Read 4 files, searched once", wl("search", 'rg "MobileClient" packages') + wl("read", "packages/mobile-core/src/mobile-client.ts") + wl("read", "packages/mobile-core/src/storage.ts") + wl("read", "packages/mobile/src/connection/pair.ts") + wl("read", "packages/mobile/app.config.ts"))}
        ${worklog(
            "s1-b",
            "Edited 2 files, ran 1 command",
            wl("edit", "packages/mobile/src/connection/saved-machines.ts  +64") + wl("edit", "packages/mobile/src/connection/pair.ts  +12 −3") + wl("run", "bun test packages/mobile-core"),
            `<div class="output"><span class="out-dim">bun test v1.4.4</span>
<span class="out-ok">✓</span> saved machines › keeps tokens out of preferences
<span class="out-ok">✓</span> saved machines › switching clears the stores
<span class="out-ok">✓</span> mobile client › reconnects after a long wakeup

 <span class="out-ok">38 pass</span>  0 fail</div>`,
        )}
        <div class="msg-agent"><p>Tests pass. The switcher closes the client before it clears anything, so a late event from the old machine can't land in the new store:</p>
        <div class="codeblock"><div class="codeblock-head"><span>saved-machines.ts</span><button class="text-btn" style="font-size:13px;min-height:32px">Copy</button></div>
<pre><span class="tok-k">export async function</span> <span class="tok-f">switchMachine</span>(id: <span class="tok-k">string</span>) {
  <span class="tok-k">await</span> client.<span class="tok-f">close</span>();
  stores.<span class="tok-f">reset</span>();
  <span class="tok-k">const</span> target = <span class="tok-k">await</span> machines.<span class="tok-f">get</span>(id);
  client.<span class="tok-f">connect</span>(target); <span class="tok-c">// token read from Keychain</span>
}</pre></div>
        <p>Next I'm adding the "remove this machine" action to the list<span class="cursor"></span></p></div>`;
    }

    function feedS2(id) {
        const done = state.resolved.has(id);
        const s = sessions[id];
        return `<div class="msg-user">Review the pairing flow before I try it on the phone.</div>
        <div class="msg-agent"><p>The exchange handles expired codes, but the manual entry trims only the code, not the host. I fixed that and want to run the linter on the package.</p></div>
        ${worklog("s2-a", "Read 3 files, edited 1", wl("read", "packages/backend/src/services/mobile-auth.ts") + wl("read", "packages/mobile/src/connection/pair.ts") + wl("edit", "packages/mobile/src/connection/pair.ts  +2 −1"))}
        ${
            done
                ? `<div class="msg-agent"><p>Lint is clean. The pairing flow looks right to me.</p></div>`
                : `<div class="ask approval"><div class="ask-kicker">${'<span class="mini-node attention"></span>'}Codex wants to run a command</div>
            <code class="ask-cmd">${esc(s.cmd)}</code><div class="ask-why">${esc(s.why)}</div>
            <div class="ask-actions"><button class="btn" data-action="resolve" data-id="${id}">Deny</button><button class="btn" data-action="resolve" data-id="${id}">Always allow</button><button class="btn primary grow" data-action="resolve" data-id="${id}">Allow once</button></div></div>`
        }`;
    }

    function feedS4(id) {
        const done = state.resolved.has(id);
        return `<div class="msg-user">Draft the release notes for v0.18. Plan first.</div>
        ${worklog("s4-a", "Read the changelog and 23 commits", wl("run", "git log v0.17.0..HEAD --oneline") + wl("read", "CHANGELOG.md"))}
        ${
            done
                ? `<div class="msg-agent"><p>Plan approved. Writing the notes now.</p></div>`
                : `<div class="ask plan"><div class="ask-kicker">Proposed plan</div>
            <ol class="plan-steps"><li>Group the 23 commits into Mobile, Sessions and Fixes.</li><li>Lead with the native iPhone and iPad app.</li><li>Call out the one-time reinstall for 0.16 users.</li><li>Keep it under 300 words and skip internal refactors.</li></ol>
            <div class="ask-actions"><button class="btn" data-action="open-feedback">Suggest changes</button><button class="btn primary grow" data-action="resolve" data-id="${id}">Approve plan</button></div></div>`
        }`;
    }

    function feedS6(id) {
        const done = state.resolved.has(id);
        const pick = state.answers[id] || "keychain";
        const opt = (v, label, note) =>
            `<button class="option" role="radio" aria-checked="${pick === v}" data-action="answer" data-id="${id}" data-value="${v}"><span class="radio"></span><span>${label}<small>${note}</small></span></button>`;
        return `<div class="msg-user">Make the Gmail token refresh survive a restart.</div>
        <div class="msg-agent"><p>There are two places the refreshed token could live, and they behave differently when the app is reinstalled.</p></div>
        ${
            done
                ? `<div class="msg-user">Keychain</div><div class="msg-agent"><p>Going with the Keychain.</p></div>`
                : `<div class="ask"><div class="ask-kicker">OpenCode has a question</div>
            <div style="font-size:15px">Which store should hold the refreshed token?</div>
            ${opt("keychain", "Keychain", "Survives restarts, stays on this Mac")}${opt("file", "Encrypted file in the app folder", "Easier to back up, lost on reinstall")}
            <div class="ask-actions" style="margin-top:12px"><button class="btn primary grow" data-action="resolve" data-id="${id}">Send answer</button></div></div>`
        }`;
    }

    function sessionHtml(id, device) {
        const s = sessions[id];
        const st = effectiveStatus(id);
        let html = '<div class="navbar">';
        if (device === "phone") html += `<button class="icon-btn" data-action="back" data-device="phone" aria-label="Back">${icons.back}</button>`;
        else html += '<span style="width:44px"></span>';
        const mini = st === "working" ? "" : st === "attention" ? " attention" : " idle";
        html += `<div class="session-top"><span class="navbar-title">${esc(s.agent)}: ${esc(s.title)}</span><small><span class="mini-node${mini}"></span>${statusLabel(id)} in ${esc(s.where)}</small></div>
            <button class="icon-btn" data-action="sheet-session" data-device="${device}" aria-label="New session">${icons.plus}</button></div>`;

        if (s.mode === "cli") {
            html += `<div class="scroll"><div class="center-state" style="padding-top:40px"><h1>Running in a terminal</h1>
                <p>Pi runs in a terminal tab on studio-mac, so the phone can only show its status. Open the task on the Mac to type into it.</p>
                <p class="code" style="font-size:13px">Started 26 min ago in task/fsevents-hang</p></div></div>`;
            return html;
        }
        if (st === "initializing") {
            html += `<div class="scroll"><div class="center-state"><h1>Starting Codex</h1><p>Preparing the session in the TSK-11 worktree. Messages you write now are sent when it's ready.</p></div></div>`;
            return html + composerHtml(id, device);
        }

        html += '<div class="scroll"><div class="feed">';
        if (st === "interrupted") {
            html += `<div class="banner-strip bad" style="margin:0"><div><strong>This session was interrupted</strong> when studio-mac restarted. You're reading its transcript.</div>
                <div class="row-actions"><button class="btn primary grow">Resume</button><button class="btn">Close</button></div></div>
                <div class="msg-user">Fit the 14 Pen icons to the 24 px grid.</div>
                <div class="msg-agent"><p>Done with 9 of 14. <code>git-branch</code> and <code>terminal</code> needed a 1 px nudge.</p></div>`;
        } else if (id === "s1") html += feedS1();
        else if (id === "s2") html += feedS2(id);
        else if (id === "s4") html += feedS4(id);
        else if (id === "s6") html += feedS6(id);
        else html += `<div class="msg-agent"><p>Backoff now doubles from 2 s up to 5 min, with jitter. Want me to add a test for the cap?</p></div>`;
        html += "</div></div>";
        if (st !== "interrupted") html += composerHtml(id, device);
        return html;
    }

    function composerHtml(id, device) {
        const st = effectiveStatus(id);
        const working = st === "working";
        let stop = "";
        if (working) {
            if (state.stopping && state.stopping.id === id) {
                stop = state.stopping.force
                    ? `<button class="stop force" data-action="force-stop" data-id="${id}">Force stop</button>`
                    : `<button class="stop" disabled>Stopping ${state.stopping.left}s</button>`;
            } else stop = `<button class="stop" data-action="interrupt" data-id="${id}">Interrupt</button>`;
        }
        return `<div class="composer"><div class="composer-box">
            <textarea rows="1" placeholder="${working ? "Queue a message for " + esc(sessions[id].agent) : "Message " + esc(sessions[id].agent)}" aria-label="Message"></textarea>
            ${stop}<button class="send" aria-label="Send">${icons.send}</button></div>
            <div class="composer-meta"><span>${esc(sessions[id].agent)} on studio-mac</span><span>${working ? "Working for 4 min" : ""}</span></div></div>`;
    }

    // ---------- Pairing and machines ----------

    function machinesHtml() {
        let html = `<div class="navbar"><button class="text-btn" data-action="back" data-device="phone">${icons.back}Back</button><span class="navbar-title">Machines</span><span style="width:60px"></span></div><div class="scroll">`;
        html += '<div class="machine-list">';
        machines.forEach((m, i) => {
            html += `<button class="machine-item" data-action="back" data-device="phone"><span class="glyph">${m.name[0].toUpperCase()}</span><span>${esc(m.name)}<small>${esc(m.note)}</small></span>${i === 0 ? '<span class="check">✓</span>' : ""}</button>`;
        });
        html += `</div><div class="fineprint">The app connects to one machine at a time. Switching closes this connection.</div>
            <div style="padding:0 16px"><button class="btn primary" style="width:100%" data-action="pair" data-device="phone">Pair a machine</button></div></div>`;
        return html;
    }

    function pairHtml() {
        let html = `<div class="navbar"><button class="text-btn" data-action="back" data-device="phone">${icons.back}Back</button><span class="navbar-title"></span><span style="width:60px"></span></div><div class="scroll"><div class="pair-body">
            <h1>Pair a machine</h1>`;
        if (!state.pairManual) {
            html += `<p>On the computer, open Taskflow, then Settings, then Mobile Access, and scan the code shown there. You only do this once.</p>
            <div class="viewfinder"><div class="corners"></div><div class="hint">Looking for a Taskflow code</div></div>
            <button class="btn" style="width:100%" data-action="pair-manual">Type the code instead</button>`;
        } else {
            html += `<p>Settings, then Mobile Access, shows the address and a code that works for 5 minutes.</p>
            <label class="field"><span>Address</span><input class="code" value="studio-mac.tail4c21.ts.net" autocapitalize="off" spellcheck="false" /></label>
            <label class="field"><span>Code</span><input class="code" placeholder="8 letters" autocapitalize="characters" /></label>
            <button class="btn primary" style="width:100%" data-action="back" data-device="phone">Pair</button>
            <button class="btn ghost" style="width:100%;margin-top:8px" data-action="pair-manual">Scan instead</button>`;
        }
        return html + "</div></div>";
    }

    function revokedHtml() {
        return `<div class="center-state"><h1>studio-mac removed this iPhone</h1>
            <p>Someone revoked this device in Taskflow's Mobile Access settings. Pair it again from the Mac, or switch to another machine.</p>
            <button class="btn primary" data-action="pair" data-device="phone">Pair again</button>
            <button class="btn" data-action="machines" data-device="phone">Switch machine</button></div>`;
    }

    // ---------- Sheets ----------

    function sessionSheetHtml() {
        let html = `<div class="sheet-scrim" data-action="close-sheet"></div><div class="sheet" role="dialog" aria-label="New session"><div class="grabber"></div>
            <div class="sheet-head"><button class="text-btn" data-action="close-sheet">Cancel</button><h2>New session</h2><span style="width:64px"></span></div><div class="sheet-body">`;
        for (const a of agents) {
            html += `<button class="pick" role="radio" aria-checked="${state.newSessionAgent === a.id}" ${a.disabled ? "disabled" : `data-action="pick-agent" data-id="${a.id}"`}>
                <span class="glyph">${a.glyph}</span><span>${a.id}<small>${a.note}</small></span></button>`;
        }
        html += `<div class="fineprint" style="padding:4px 2px">Uses ${esc(state.newSessionAgent)}'s default model and settings from studio-mac.</div></div>
            <div class="sheet-foot"><button class="btn primary" data-action="close-sheet">Start ${esc(state.newSessionAgent)}</button></div></div>`;
        return html;
    }

    function taskSheetHtml() {
        const nt = state.newTask;
        let html = `<div class="sheet-scrim" data-action="close-sheet"></div><div class="sheet" role="dialog" aria-label="New task"><div class="grabber"></div>
            <div class="sheet-head"><button class="text-btn" data-action="close-sheet">Cancel</button><h2>New task</h2><span style="width:64px"></span></div><div class="sheet-body">
            <label class="field"><span>Title</span><input placeholder="What should get done" /></label>
            <div class="field"><span>Project</span><div class="chips">`;
        for (const p of projects) html += `<button class="chip" role="radio" aria-checked="${nt.project === p.id}" data-action="pick-project" data-id="${p.id}">${p.name}</button>`;
        html += `</div></div>
            <div class="toggle-row"><span>Own worktree<small>A branch and folder just for this task</small></span><button class="switch" role="switch" aria-checked="${nt.worktree}" data-action="toggle-wt" aria-label="Own worktree"></button></div>
            <div class="toggle-row"><span>Start Claude when ready<small>Waits for the worktree to finish setting up</small></span><button class="switch" role="switch" aria-checked="${nt.startAgent}" data-action="toggle-start" aria-label="Start Claude when ready"></button></div>
            </div><div class="sheet-foot"><button class="btn primary" data-action="close-sheet">Create task</button></div></div>`;
        return html;
    }

    // ---------- Banner ----------

    function fireBanner() {
        const layer = $("#phone-banner");
        layer.innerHTML = `<button class="alert" data-action="open-session" data-id="s2" data-device="phone"><span class="node attention"></span>
            <span><strong>Codex needs approval</strong><span>Run bun run lint packages/mobile in TSK-11</span></span></button>`;
        clearTimeout(fireBanner.t);
        fireBanner.t = setTimeout(() => (layer.innerHTML = ""), 5000);
    }

    // ---------- Render ----------

    function renderPhone() {
        const screen = $("#phone-screen");
        const top = state.phoneStack[state.phoneStack.length - 1];
        if (state.conn === "revoked" && top.screen === "overview") screen.innerHTML = revokedHtml();
        else if (top.screen === "overview") screen.innerHTML = overviewHtml("phone", null);
        else if (top.screen === "task") screen.innerHTML = taskHtml(top.id, "phone");
        else if (top.screen === "session") screen.innerHTML = sessionHtml(top.id, "phone");
        else if (top.screen === "machines") screen.innerHTML = machinesHtml();
        else if (top.screen === "pair") screen.innerHTML = pairHtml();
        const sheets = $("#phone-sheets");
        sheets.innerHTML = state.phoneSheet === "session" ? sessionSheetHtml() : state.phoneSheet === "task" ? taskSheetHtml() : "";
    }

    function renderPad() {
        $("#pad-side").innerHTML = state.conn === "revoked" ? revokedHtml().replace("iPhone", "iPad") : overviewHtml("pad", state.padSelection);
        const sel = state.padSelection;
        $("#pad-main").innerHTML = !sel ? '<div class="pad-empty">Pick a session</div>' : sel.screen === "task" ? taskHtml(sel.id, "pad") : sessionHtml(sel.id, "pad");
    }

    function render() {
        renderPhone();
        renderPad();
    }

    // ---------- Events ----------

    document.addEventListener("click", (e) => {
        const el = e.target.closest("[data-action]");
        if (!el) return;
        const a = el.dataset.action;
        const device = el.dataset.device;
        const id = el.dataset.id;
        const push = (entry) => state.phoneStack.push(entry);
        if (a === "open-session" || a === "open-task") {
            const entry = { screen: a === "open-session" ? "session" : "task", id };
            if (device === "pad") state.padSelection = entry;
            else push(entry);
            $("#phone-banner").innerHTML = "";
        } else if (a === "back") {
            if (state.phoneStack.length > 1) state.phoneStack.pop();
            if (state.conn === "revoked") setConn("connected");
        } else if (a === "machines") push({ screen: "machines" });
        else if (a === "pair") push({ screen: "pair" });
        else if (a === "pair-manual") state.pairManual = !state.pairManual;
        else if (a === "resolve") state.resolved.add(id);
        else if (a === "answer") state.answers[id] = el.dataset.value;
        else if (a === "toggle-log") {
            const key = el.dataset.key;
            if (state.worklogOpen.has(key)) state.worklogOpen.delete(key);
            else state.worklogOpen.add(key);
        } else if (a === "sheet-session") state.phoneSheet = device === "pad" ? null : "session";
        else if (a === "sheet-task") state.phoneSheet = device === "pad" ? null : "task";
        else if (a === "close-sheet") state.phoneSheet = null;
        else if (a === "pick-agent") state.newSessionAgent = id;
        else if (a === "pick-project") state.newTask.project = id;
        else if (a === "toggle-wt") state.newTask.worktree = !state.newTask.worktree;
        else if (a === "toggle-start") state.newTask.startAgent = !state.newTask.startAgent;
        else if (a === "retry") setConn("connected");
        else if (a === "interrupt") startStopping(id);
        else if (a === "force-stop") state.stopping = null;
        else return;
        render();
    });

    function startStopping(id) {
        state.stopping = { id, left: 10, force: false };
        clearInterval(startStopping.t);
        startStopping.t = setInterval(() => {
            if (!state.stopping) return clearInterval(startStopping.t);
            state.stopping.left -= 1;
            if (state.stopping.left <= 0) {
                state.stopping.force = true;
                clearInterval(startStopping.t);
            }
            render();
        }, 1000);
    }

    function setConn(conn) {
        state.conn = conn;
        for (const b of document.querySelectorAll("[data-conn]")) b.setAttribute("aria-pressed", String(b.dataset.conn === conn));
        if (conn === "revoked") state.phoneStack = [{ screen: "overview" }];
    }

    for (const b of document.querySelectorAll("[data-conn]"))
        b.addEventListener("click", () => {
            setConn(b.dataset.conn);
            render();
        });
    $("#fire-banner").addEventListener("click", () => {
        state.resolved.delete("s2");
        render();
        fireBanner();
    });
    $("#reset").addEventListener("click", () => {
        state.phoneStack = [{ screen: "overview" }];
        state.phoneSheet = null;
        render();
    });

    // ---------- Icons (stroke uses currentColor) ----------

    const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const icons = {
        back: svg('<path d="M15 5l-7 7 7 7"/>'),
        plus: svg('<path d="M12 5v14M5 12h14"/>'),
        machines: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
        send: svg('<path d="M12 19V5M5 12l7-7 7 7"/>'),
        chev: svg('<path d="M9 6l6 6-6 6"/>'),
    };

    initThemes();
    render();
})();

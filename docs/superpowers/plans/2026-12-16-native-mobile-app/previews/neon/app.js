(() => {
  const THEMES = window.TASKFLOW_THEMES || [];
  const DATA = window.TASKFLOW_DATA;

  const state = {
    themeId: "catppuccin-mocha",
    layout: "both",
    fitScale: true,

    // App domain state (shared live between iPhone & iPad previews)
    activeMachineId: "studio-mac",
    connectionState: "normal", // "normal" | "offline" | "revoked"
    banner: null, // null | { kind: "waiting" | "done", title, sub, sessionId }

    // Navigation
    iphoneScreen: "overview", // "overview" | "task" | "session" | "pairing"
    selectedTaskId: "tsk-11",
    selectedSessionId: "sess-claude-11",
    collapsedProjects: {},

    // Sheets (rendered inside active device(s))
    activeSheet: null, // null | "new-session" | "new-task" | "machines"
    sheetTargetDevice: "both", // "iphone" | "ipad" | "both"

    // Form states
    pairingTab: "qr", // "qr" | "manual"
    pairHost: "studio-mac.tail7b42.ts.net",
    pairCode: "TF-842-K9Q",
    newSessionAgent: "claude",
    newTaskTitle: "",
    newTaskProject: "taskflow",
    newTaskWorktree: true,

    // Composer & Interrupt -> Force stop timer (10s escalation)
    draftBySession: {},
    interruptState: {
      active: false,
      secondsLeft: 10,
      escalated: false,
      timerId: null
    }
  };

  /* ------------------------------------------------------------------------
     Icons (crisp 1.6px stroke SF-inspired line icons, RN vector-icon ready)
     ------------------------------------------------------------------------ */
  const IC = {
    chevronDown: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    chevronRight: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    chevronLeft: `<svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M11 4.5L6.5 9 11 13.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    plus: `<svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 3.75v10.5M3.75 9h10.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
    link: `<svg width="17" height="17" viewBox="0 0 18 18" fill="none"><rect x="2.75" y="2.75" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="10.25" y="2.75" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/><rect x="2.75" y="10.25" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.5"/><path d="M10.75 11.25h2v2h2.25M10.75 14.75h1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
    branch: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><circle cx="5" cy="3.5" r="1.75" stroke="currentColor" stroke-width="1.4"/><circle cx="5" cy="12.5" r="1.75" stroke="currentColor" stroke-width="1.4"/><circle cx="11.5" cy="6.5" r="1.75" stroke="currentColor" stroke-width="1.4"/><path d="M5 5.25v5.5M11.5 8.25c0 2-1.5 2.5-6.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
    terminal: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3.5 5l3 3-3 3M8.25 11h4.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    close: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
    send: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 12.5V3.5M4.25 7.25L8 3.5l3.75 3.75" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    stop: `<svg width="13" height="13" viewBox="0 0 14 14" fill="none"><rect x="2.5" y="2.5" width="9" height="9" rx="1.8" fill="currentColor"/></svg>`,
    dots: `<svg width="18" height="18" viewBox="0 0 18 18" fill="none"><circle cx="4.5" cy="9" r="1.3" fill="currentColor"/><circle cx="9" cy="9" r="1.3" fill="currentColor"/><circle cx="13.5" cy="9" r="1.3" fill="currentColor"/></svg>`,
    check: `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    wifiOff: `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M3 3l14 14M6.8 11.4a4.5 4.5 0 016.1-.3M4.2 8.4a8.2 8.2 0 019.9-1.1M10 15.2h.01" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
    shieldOff: `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M10 2.5l6.5 2.5v4.7c0 3.9-2.7 6.8-6.5 7.8-3.8-1-6.5-3.9-6.5-7.8V5L10 2.5z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M7.5 7.5l5 5M12.5 7.5l-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
    server: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none"><rect x="2.5" y="2.5" width="11" height="4.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><rect x="2.5" y="9" width="11" height="4.5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><circle cx="5" cy="4.75" r=".8" fill="currentColor"/><circle cx="5" cy="11.25" r=".8" fill="currentColor"/></svg>`,
    signal: `<svg width="16" height="11" viewBox="0 0 16 11" fill="none"><rect x="1" y="7" width="2.4" height="4" rx=".8" fill="currentColor"/><rect x="5" y="5" width="2.4" height="6" rx=".8" fill="currentColor"/><rect x="9" y="2.8" width="2.4" height="8.2" rx=".8" fill="currentColor"/><rect x="13" y="0.8" width="2.4" height="10.2" rx=".8" fill="currentColor"/></svg>`,
    wifi: `<svg width="15" height="11" viewBox="0 0 15 11" fill="none"><path d="M1.5 3.6a8.8 8.8 0 0112 0M3.8 6.2a5.5 5.5 0 017.4 0M6.2 8.7a2.1 2.1 0 012.6 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
    battery: `<svg width="24" height="12" viewBox="0 0 24 12" fill="none"><rect x="1" y="1.5" width="19" height="9" rx="2.5" stroke="currentColor" stroke-width="1.3" opacity=".6"/><rect x="2.8" y="3.3" width="14.5" height="5.4" rx="1.2" fill="currentColor"/><path d="M21.5 4.2v3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".6"/></svg>`
  };

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  function esc(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getAgent(agentId) {
    return DATA.agents.find((a) => a.id === agentId) || DATA.agents[0];
  }

  function getMachine(id) {
    return DATA.machines.find((m) => m.id === id) || DATA.machines[0];
  }

  function findTaskById(taskId) {
    for (const p of DATA.projects) {
      for (const t of p.tasks) {
        if (t.id === taskId) return { project: p, task: t };
      }
    }
    return { project: DATA.projects[0], task: DATA.projects[0].tasks[0] };
  }

  function findSessionById(sessionId) {
    for (const p of DATA.projects) {
      for (const s of p.directSessions) {
        if (s.id === sessionId) return { project: p, task: null, session: s };
      }
      for (const t of p.tasks) {
        for (const s of t.sessions) {
          if (s.id === sessionId) return { project: p, task: t, session: s };
        }
      }
    }
    const p = DATA.projects[0];
    const t = p.tasks[0];
    return { project: p, task: t, session: t.sessions[0] };
  }

  function getWaitingItems() {
    const out = [];
    for (const p of DATA.projects) {
      for (const s of p.directSessions) {
        if (s.status === "waiting") {
          out.push({ project: p, task: null, session: s });
        }
      }
      for (const t of p.tasks) {
        for (const s of t.sessions) {
          if (s.status === "waiting") {
            out.push({ project: p, task: t, session: s });
          }
        }
      }
    }
    return out;
  }

  function countActiveSessionsInProject(project) {
    let total = project.directSessions.length;
    let waiting = project.directSessions.filter((s) => s.status === "waiting").length;
    for (const t of project.tasks) {
      total += t.sessions.length;
      waiting += t.sessions.filter((s) => s.status === "waiting").length;
    }
    return { total, waiting };
  }

  function statusTagHTML(status) {
    if (status === "waiting") {
      return `<span class="status-tag is-waiting"><span class="status-dot is-waiting"></span>Waiting</span>`;
    }
    if (status === "working") {
      return `<span class="status-tag is-working"><span class="status-dot is-working"></span>Working</span>`;
    }
    if (status === "starting") {
      return `<span class="status-tag is-starting"><span class="status-dot is-starting"></span>Starting</span>`;
    }
    if (status === "interrupted") {
      return `<span class="status-tag is-interrupted"><span class="status-dot is-interrupted"></span>Interrupted</span>`;
    }
    return `<span class="status-tag is-cli">CLI</span>`;
  }

  function slugifyBranch(title) {
    const slug = (title || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 34);
    return `task/${slug || "new-task"}`;
  }

  /* ------------------------------------------------------------------------
     Theme Application
     ------------------------------------------------------------------------ */
  function applyTheme(themeId) {
    const theme = THEMES.find((t) => t.id === themeId) || THEMES[0];
    if (!theme) return;
    state.themeId = theme.id;

    const root = document.documentElement;
    for (const [k, v] of Object.entries(theme.css)) {
      root.style.setProperty(k, v);
    }
    if (theme.ansi) {
      root.style.setProperty("--ansi-red", theme.ansi.red);
      root.style.setProperty("--ansi-green", theme.ansi.green);
      root.style.setProperty("--ansi-yellow", theme.ansi.yellow);
      root.style.setProperty("--ansi-blue", theme.ansi.blue);
      root.style.setProperty("--ansi-magenta", theme.ansi.magenta);
      root.style.setProperty("--ansi-cyan", theme.ansi.cyan);
    }

    const sel = document.getElementById("theme-select");
    if (sel) sel.value = theme.id;

    document.querySelectorAll(".theme-chip").forEach((chip) => {
      chip.classList.toggle("is-active", chip.dataset.theme === theme.id);
    });
  }

  function initThemeControls() {
    const sel = document.getElementById("theme-select");
    const strip = document.getElementById("theme-strip");
    sel.innerHTML = THEMES.map(
      (t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`
    ).join("");

    strip.innerHTML = THEMES.map((t) => {
      const bg = t.css["--background"];
      const acc = t.css["--accent"];
      const warn = t.css["--warning"];
      return `<button class="theme-chip" data-theme="${esc(t.id)}">
        <span class="theme-dots" aria-hidden="true">
          <span class="theme-dot" style="background:${bg};box-shadow:0 0 0 1px ${t.css["--foreground"]}"></span>
          <span class="theme-dot" style="background:${acc}"></span>
          <span class="theme-dot" style="background:${warn}"></span>
        </span>
        <span>${esc(t.name)}</span>
      </button>`;
    }).join("");

    sel.addEventListener("change", (e) => applyTheme(e.target.value));
    strip.addEventListener("click", (e) => {
      const btn = e.target.closest(".theme-chip");
      if (btn) applyTheme(btn.dataset.theme);
    });
  }

  /* ------------------------------------------------------------------------
     Interrupt -> Force stop 10-second Escalation Timer
     ------------------------------------------------------------------------ */
  function clearInterruptTimer() {
    if (state.interruptState.timerId) {
      clearInterval(state.interruptState.timerId);
    }
    state.interruptState = {
      active: false,
      secondsLeft: 10,
      escalated: false,
      timerId: null
    };
  }

  function beginInterrupt() {
    if (state.interruptState.active) return;
    state.interruptState.active = true;
    state.interruptState.secondsLeft = 10;
    state.interruptState.escalated = false;
    state.interruptState.timerId = setInterval(() => {
      state.interruptState.secondsLeft -= 1;
      if (state.interruptState.secondsLeft <= 0) {
        clearInterval(state.interruptState.timerId);
        state.interruptState.timerId = null;
        state.interruptState.secondsLeft = 0;
        state.interruptState.escalated = true;
      }
      render();
    }, 1000);
    render();
  }

  function fastForwardInterrupt() {
    if (state.interruptState.timerId) {
      clearInterval(state.interruptState.timerId);
      state.interruptState.timerId = null;
    }
    state.interruptState.active = true;
    state.interruptState.secondsLeft = 0;
    state.interruptState.escalated = true;
    render();
  }

  function executeForceStop() {
    clearInterruptTimer();
    const { session } = findSessionById(state.selectedSessionId);
    if (session) {
      session.status = "interrupted";
      session.streaming = false;
      session.waitingReason = "Session interrupted";
    }
    syncSimButtons();
    render();
  }

  /* ------------------------------------------------------------------------
     Shared UI Partials
     ------------------------------------------------------------------------ */
  function renderAlertBannerHTML() {
    if (!state.banner) return "";
    const isDone = state.banner.kind === "done";
    return `
      <div class="alert-banner-wrap" role="status" aria-live="polite">
        <div class="alert-banner ${isDone ? "is-done" : ""}">
          <span class="status-dot ${isDone ? "is-working" : "is-waiting"}"></span>
          <div class="alert-banner-body">
            <div class="alert-banner-title">${esc(state.banner.title)}</div>
            <div class="alert-banner-sub">${esc(state.banner.sub)}</div>
          </div>
          <button class="alert-banner-btn" data-action="banner-open" data-session-id="${esc(state.banner.sessionId)}">Open</button>
          <button class="alert-banner-close" data-action="banner-dismiss" aria-label="Dismiss alert">${IC.close}</button>
        </div>
      </div>
    `;
  }

  function renderConnectionErrorHTML() {
    const machine = getMachine(state.activeMachineId);
    const other = DATA.machines.find((m) => m.id !== machine.id) || DATA.machines[0];

    if (state.connectionState === "offline") {
      return `
        <div class="state-panel is-offline">
          <div class="state-icon is-offline">${IC.wifiOff}</div>
          <div>
            <div class="state-heading">Can't reach ${esc(machine.name)}</div>
            <p class="state-copy">Tailscale appears off or this Mac is asleep. Turn on Tailscale in iOS Settings, or switch to another saved machine.</p>
          </div>
          <div class="state-host-pill">${esc(machine.host)}</div>
          <div class="state-actions">
            <button class="btn-primary" data-action="retry-connect">Retry connection</button>
            <button class="btn-secondary" data-action="switch-machine" data-machine-id="${esc(other.id)}">Switch to ${esc(other.name)}</button>
          </div>
        </div>
      `;
    }

    if (state.connectionState === "revoked") {
      return `
        <div class="state-panel is-revoked">
          <div class="state-icon is-revoked">${IC.shieldOff}</div>
          <div>
            <div class="state-heading">Device access revoked</div>
            <p class="state-copy">This device was removed from ${esc(machine.name)} in Taskflow desktop settings. Pair again to reconnect.</p>
          </div>
          <div class="state-host-pill">${esc(machine.host)}</div>
          <div class="state-actions">
            <button class="btn-primary" data-action="go-repair">Re-pair ${esc(machine.name)}</button>
            <button class="btn-secondary" data-action="switch-machine" data-machine-id="${esc(other.id)}">Switch to ${esc(other.name)}</button>
          </div>
        </div>
      `;
    }

    return "";
  }

  function renderOverviewContentHTML(device) {
    if (state.connectionState !== "normal") {
      if (device === "ipad") {
        const m = getMachine(state.activeMachineId);
        const msg = state.connectionState === "offline"
          ? `Waiting for ${m.name} to come back online over Tailscale.`
          : `Access revoked on ${m.name}. Re-pair to reload projects and active sessions.`;
        return `<div class="screen-scroll"><div class="rail-offline-note">${esc(msg)}</div></div>`;
      }
      return `<div class="screen-scroll">${renderConnectionErrorHTML()}</div>`;
    }

    const waitingItems = getWaitingItems();
    const isIpad = device === "ipad";

    const attentionHTML = waitingItems.length
      ? `
        <div class="section-head ${isIpad ? "is-compact" : ""}">
          <div class="section-title">
            <span>Waiting for you</span>
            <span class="count-pill is-warn">${waitingItems.length}</span>
          </div>
        </div>
        <div class="attention-dock">
          ${waitingItems.map(({ project, task, session }) => {
            const ag = getAgent(session.agentId);
            const selected = isIpad && session.id === state.selectedSessionId;
            const loc = task ? task.title : `${project.name} (project)`;
            return `
              <button class="attention-item ${selected ? "is-selected" : ""}" data-action="open-session" data-session-id="${esc(session.id)}" data-device="${device}">
                <span class="agent-badge ${ag.cls}">${ag.glyph}</span>
                <div class="attention-body">
                  <div class="attention-ask">${esc(session.waitingReason)}</div>
                  <div class="attention-meta">
                    <span class="attention-meta-task">${esc(loc)}</span>
                    <span>${esc(session.updatedAt)}</span>
                  </div>
                </div>
                <span class="attention-chevron">${IC.chevronRight}</span>
              </button>
            `;
          }).join("")}
        </div>
      `
      : "";

    const projectsHTML = DATA.projects.map((p) => {
      const collapsed = !!state.collapsedProjects[p.id];
      const counts = countActiveSessionsInProject(p);

      const directHTML = p.directSessions.length
        ? `
          <div class="project-direct-label">Project sessions</div>
          <div class="session-list">
            ${p.directSessions.map((s) => renderOverviewSessionRowHTML(s, device)).join("")}
          </div>
        `
        : "";

      const tasksHTML = p.tasks.map((t) => {
        const behindHTML = t.behind > 0 ? `<span class="git-behind">↓${t.behind}</span>` : "";
        const diffHTML = (t.added || t.deleted)
          ? `<span class="git-add">+${t.added}</span><span class="git-del">−${t.deleted}</span>`
          : `<span class="git-clean">clean</span>`;

        return `
          <div class="task-group">
            <button class="task-row" data-action="open-task" data-task-id="${esc(t.id)}" data-device="${device}">
              <div class="task-row-top">
                <span class="task-title">${esc(t.title)}</span>
              </div>
              <div class="git-line">
                <span class="git-branch">${esc(t.branch)}</span>
                <span class="git-stats">${behindHTML}${diffHTML}</span>
              </div>
            </button>
            <div class="session-list">
              ${t.sessions.map((s) => renderOverviewSessionRowHTML(s, device)).join("")}
            </div>
          </div>
        `;
      }).join("");

      return `
        <div class="project-block">
          <button class="project-row" data-action="toggle-project" data-project-id="${esc(p.id)}">
            <span class="project-row-left">
              <span class="project-chevron ${collapsed ? "is-collapsed" : ""}">${IC.chevronDown}</span>
              <span class="project-name">${esc(p.name)}</span>
            </span>
            <span class="project-row-right">
              ${counts.waiting > 0 ? `<span class="count-pill is-warn">${counts.waiting}</span>` : ""}
              <span class="count-pill">${counts.total}</span>
            </span>
          </button>
          ${collapsed ? "" : `<div class="task-ledger">${directHTML}${tasksHTML}</div>`}
        </div>
      `;
    }).join("");

    return `
      <div class="screen-scroll">
        ${attentionHTML}
        <div class="section-head ${isIpad ? "is-compact" : ""}">
          <div class="section-title">Projects</div>
        </div>
        ${projectsHTML}
        <div style="height: 14px"></div>
      </div>
    `;
  }

  function renderOverviewSessionRowHTML(s, device) {
    const ag = getAgent(s.agentId);
    const isIpad = device === "ipad";
    const selected = isIpad && s.id === state.selectedSessionId;

    if (s.mode === "cli") {
      return `
        <div class="session-row is-cli-row" aria-label="Read-only terminal session">
          <span class="agent-badge is-sm agent-cli">${IC.terminal}</span>
          <div class="session-row-body">
            <div class="session-row-top">
              <span class="session-row-agent">${esc(ag.name)}</span>
              ${statusTagHTML("cli")}
            </div>
            <div class="session-row-sub">Running in a terminal on ${esc(s.machineName)}</div>
          </div>
        </div>
      `;
    }

    const subCls = s.status === "waiting" ? "session-row-sub is-warn" : "session-row-sub";
    return `
      <button class="session-row ${selected ? "is-selected" : ""}" data-action="open-session" data-session-id="${esc(s.id)}" data-device="${device}">
        <span class="agent-badge is-sm ${ag.cls}">${ag.glyph}</span>
        <div class="session-row-body">
          <div class="session-row-top">
            <span class="session-row-agent">${esc(ag.name)}</span>
            ${statusTagHTML(s.status)}
          </div>
          <div class="${subCls}">${esc(s.waitingReason)}</div>
        </div>
      </button>
    `;
  }

  function renderWorklogHTML(wl, sessionId) {
    if (!wl) return "";
    const rowsHTML = wl.expanded
      ? `
        <div class="worklog-rows">
          ${wl.steps.map((st) => `
            <div class="tool-row">
              <div class="tool-row-head">
                <span class="tool-row-left">
                  <span class="tool-verb ${st.cls}">${esc(st.verb)}</span>
                  <span class="tool-target">${esc(st.target)}</span>
                </span>
                <span class="tool-result ${st.result && st.result.includes("passed") ? "is-ok" : ""}">${esc(st.result)}</span>
              </div>
              ${st.output ? `<div class="cmd-output">${st.output}</div>` : ""}
            </div>
          `).join("")}
        </div>
      `
      : "";

    return `
      <div class="worklog">
        <button class="worklog-toggle" data-action="toggle-worklog" data-session-id="${esc(sessionId)}" data-worklog-id="${esc(wl.id)}">
          <span class="worklog-toggle-left">
            <span class="project-chevron ${wl.expanded ? "" : "is-collapsed"}">${IC.chevronDown}</span>
            <span class="worklog-summary">${esc(wl.summary)}</span>
          </span>
          <span class="worklog-dur">${esc(wl.duration)}</span>
        </button>
        ${rowsHTML}
      </div>
    `;
  }

  function renderApprovalCardHTML(appr, sessionId) {
    if (!appr) return "";
    if (appr.resolved) {
      return `
        <div class="hitl-card is-resolved">
          <div class="hitl-head">
            <div class="hitl-title">${esc(appr.title)}</div>
            <span class="resolved-pill">${IC.check} ${esc(appr.resolved)}</span>
          </div>
          <div class="hitl-body">
            <div class="approval-cmd">$ ${esc(appr.command)}</div>
          </div>
        </div>
      `;
    }

    return `
      <div class="hitl-card is-approval">
        <div class="hitl-head">
          <div class="hitl-title">
            <span class="status-dot is-waiting"></span>
            <span>${esc(appr.title)}</span>
          </div>
          ${statusTagHTML("waiting")}
        </div>
        <div class="hitl-body">
          <div class="hitl-desc">${esc(appr.desc)}</div>
          <div class="approval-cmd">$ ${esc(appr.command)}</div>
          <div class="approval-cwd">${esc(appr.cwd)}</div>
          <div class="hitl-actions">
            <button class="btn-primary" data-action="resolve-approval" data-session-id="${esc(sessionId)}" data-approval-id="${esc(appr.id)}" data-choice="Allowed once">Allow once</button>
            <button class="btn-secondary" data-action="resolve-approval" data-session-id="${esc(sessionId)}" data-approval-id="${esc(appr.id)}" data-choice="Always allowed">Always allow</button>
            <button class="btn-danger-tint" data-action="resolve-approval" data-session-id="${esc(sessionId)}" data-approval-id="${esc(appr.id)}" data-choice="Denied">Deny</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderQuestionCardHTML(q, sessionId) {
    if (!q) return "";
    const answered = !!q.answered;
    return `
      <div class="hitl-card ${answered ? "is-resolved" : "is-question"}">
        <div class="hitl-head">
          <div class="hitl-title">
            <span class="status-dot ${answered ? "is-working" : "is-starting"}"></span>
            <span>${esc(q.title)}</span>
          </div>
          ${answered ? `<span class="resolved-pill">${IC.check} Answered</span>` : ""}
        </div>
        <div class="hitl-body">
          <div class="hitl-desc">${esc(q.desc)}</div>
          <div class="q-options">
            ${q.options.map((opt) => {
              const picked = q.selected === opt.id;
              return `
                <button class="q-option ${picked ? "is-picked" : ""}" data-action="pick-question" data-session-id="${esc(sessionId)}" data-question-id="${esc(q.id)}" data-option-id="${esc(opt.id)}">
                  <span class="q-radio" aria-hidden="true"></span>
                  <div>
                    <div class="q-opt-title">${esc(opt.title)}</div>
                    <div class="q-opt-detail">${esc(opt.detail)}</div>
                  </div>
                </button>
              `;
            }).join("")}
          </div>
          ${!answered ? `
            <div class="hitl-actions">
              <button class="btn-primary" data-action="submit-question" data-session-id="${esc(sessionId)}" data-question-id="${esc(q.id)}">Send answer</button>
            </div>
          ` : ""}
        </div>
      </div>
    `;
  }

  function renderPlanCardHTML(plan, sessionId) {
    if (!plan) return "";
    return `
      <div class="hitl-card ${plan.resolved ? "is-resolved" : "is-plan"}">
        <div class="hitl-head">
          <div class="hitl-title">${esc(plan.title)}</div>
          ${plan.resolved ? `<span class="resolved-pill">${IC.check} ${esc(plan.resolved)}</span>` : ""}
        </div>
        <div class="hitl-body">
          <div class="hitl-desc">${esc(plan.desc)}</div>
          <div class="plan-steps">
            ${plan.steps.map((step, i) => `
              <div class="plan-step">
                <span class="plan-step-num">${i + 1}.</span>
                <span>${esc(step)}</span>
              </div>
            `).join("")}
          </div>
          ${!plan.resolved ? `
            <div class="hitl-actions">
              <button class="btn-primary" data-action="resolve-plan" data-session-id="${esc(sessionId)}" data-plan-id="${esc(plan.id)}" data-choice="Plan approved">Approve plan</button>
              <button class="btn-secondary" data-action="resolve-plan" data-session-id="${esc(sessionId)}" data-plan-id="${esc(plan.id)}" data-choice="Changes requested">Request changes</button>
            </div>
          ` : ""}
        </div>
      </div>
    `;
  }

  function renderSessionBodyHTML(session) {
    const ag = getAgent(session.agentId);
    const turns = session.turns || [];

    const turnsHTML = turns.map((turn) => {
      if (turn.kind === "user") {
        return `
          <div class="turn-user">
            <div class="turn-header">
              <span class="turn-who">You</span>
              <span class="turn-time">${esc(turn.time)}</span>
            </div>
            <div class="turn-user-text">${esc(turn.text)}</div>
          </div>
        `;
      }

      const handoffHTML = turn.handoff
        ? `<div class="handoff-rule">Continued from ${esc(getMachine(state.activeMachineId).name)}</div>`
        : "";

      const codeHTML = turn.code
        ? `
          <div class="code-block">
            <div class="code-head">
              <span>${esc(turn.code.file)}</span>
              <span>${esc(turn.code.lang)}</span>
            </div>
            <pre class="code-pre"><code>${turn.code.html}</code></pre>
          </div>
        `
        : "";

      const streamHTML = turn.streamingTail
        ? `<div class="prose"><p>${esc(turn.streamingTail)}${session.streaming ? `<span class="stream-cursor" aria-hidden="true"></span>` : "."}</p></div>`
        : "";

      return `
        ${handoffHTML}
        <article class="turn-assistant">
          <div class="turn-header">
            <span class="turn-who">
              <span class="agent-badge is-sm ${ag.cls}">${ag.glyph}</span>
              <span>${esc(ag.name)}</span>
            </span>
            <span class="turn-time">${esc(turn.time)}</span>
          </div>
          ${turn.lead ? `<div class="prose"><p>${turn.lead}</p></div>` : ""}
          ${renderWorklogHTML(turn.worklog, session.id)}
          ${codeHTML}
          ${renderWorklogHTML(turn.worklog2, session.id)}
          ${streamHTML}
          ${renderApprovalCardHTML(turn.approval, session.id)}
          ${renderQuestionCardHTML(turn.question, session.id)}
          ${renderPlanCardHTML(turn.plan, session.id)}
        </article>
      `;
    }).join("");

    return `<div class="screen-scroll"><div class="chat-stream">${turnsHTML}</div></div>`;
  }

  function renderComposerHTML(session, device) {
    if (session.status === "interrupted") {
      return `
        <div class="composer-dock">
          <div class="interrupted-bar">
            <div>
              <div class="interrupted-copy-title">Session interrupted</div>
              <div class="interrupted-copy-sub">The agent stopped mid-turn. Resume from the last checkpoint or close this session.</div>
            </div>
            <div class="interrupted-actions">
              <button class="btn-primary" data-action="resume-session" data-session-id="${esc(session.id)}">Resume</button>
              <button class="btn-secondary" data-action="close-session" data-session-id="${esc(session.id)}" data-device="${device}">Close</button>
            </div>
          </div>
        </div>
      `;
    }

    const ag = getAgent(session.agentId);
    const draft = state.draftBySession[session.id] || "";
    const isInterrupting = state.interruptState.active;
    const isForce = state.interruptState.escalated;

    let actionBtn = "";
    let hintHTML = "";

    if (session.streaming && !draft.trim()) {
      if (isForce) {
        actionBtn = `<button class="composer-btn is-force" data-action="force-stop">${IC.stop} Force stop</button>`;
        hintHTML = `
          <div class="composer-hint">
            <span>Agent did not stop after 10 s.</span>
            <button class="composer-hint-link" data-action="cancel-interrupt">Keep waiting</button>
          </div>
        `;
      } else if (isInterrupting) {
        actionBtn = `<button class="composer-btn is-interrupt" data-action="fast-forward-interrupt">${IC.stop} Stopping ${state.interruptState.secondsLeft}s</button>`;
        hintHTML = `
          <div class="composer-hint">
            <span>Interrupt sent. Escalates to Force stop in ${state.interruptState.secondsLeft}s.</span>
            <button class="composer-hint-link" data-action="fast-forward-interrupt">Skip to Force stop</button>
          </div>
        `;
      } else {
        actionBtn = `<button class="composer-btn is-interrupt" data-action="interrupt-session">${IC.stop} Interrupt</button>`;
        hintHTML = `
          <div class="composer-hint">
            <span>${esc(ag.name)} is active. Tap Interrupt to stop (10s to Force stop).</span>
          </div>
        `;
      }
    } else {
      actionBtn = `<button class="composer-btn is-send" data-action="send-message" data-session-id="${esc(session.id)}">${IC.send} Send</button>`;
    }

    return `
      <div class="composer-dock">
        <div class="composer-inner">
          <textarea
            class="composer-field"
            rows="1"
            placeholder="Message ${esc(ag.name)}…"
            data-input="composer"
            data-session-id="${esc(session.id)}"
            aria-label="Message ${esc(ag.name)}"
          >${esc(draft)}</textarea>
          ${actionBtn}
        </div>
        ${hintHTML}
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     Sheets (New Session, New Task, Machine Switcher)
     ------------------------------------------------------------------------ */
  function renderSheetHTML(device) {
    if (!state.activeSheet) return "";
    if (state.sheetTargetDevice !== "both" && state.sheetTargetDevice !== device) return "";

    if (state.activeSheet === "new-session") {
      const { task } = findTaskById(state.selectedTaskId);
      return `
        <div class="sheet-overlay" data-action="close-sheet-backdrop">
          <div class="sheet-card" role="dialog" aria-modal="true" aria-label="New session">
            <div class="sheet-grabber"></div>
            <div class="sheet-head">
              <div>
                <div class="sheet-title">New session</div>
                <div class="nav-title-sub">In ${esc(task.title)}</div>
              </div>
              <button class="icon-btn" data-action="close-sheet" aria-label="Close">${IC.close}</button>
            </div>
            <div class="sheet-body">
              <div class="agent-grid">
                ${DATA.agents.map((ag) => `
                  <button class="agent-pick ${state.newSessionAgent === ag.id ? "is-picked" : ""}" data-action="pick-agent" data-agent-id="${esc(ag.id)}">
                    <span class="agent-badge is-lg ${ag.cls}">${ag.glyph}</span>
                    <div>
                      <div class="agent-pick-name">${esc(ag.name)}</div>
                      <div class="agent-pick-desc">${esc(ag.role)}</div>
                    </div>
                  </button>
                `).join("")}
              </div>
              <button class="btn-primary" data-action="confirm-new-session" data-device="${device}">Start ${esc(getAgent(state.newSessionAgent).name)} session</button>
            </div>
          </div>
        </div>
      `;
    }

    if (state.activeSheet === "new-task") {
      const branchPreview = slugifyBranch(state.newTaskTitle);
      return `
        <div class="sheet-overlay" data-action="close-sheet-backdrop">
          <div class="sheet-card" role="dialog" aria-modal="true" aria-label="New task">
            <div class="sheet-grabber"></div>
            <div class="sheet-head">
              <div class="sheet-title">New task</div>
              <button class="icon-btn" data-action="close-sheet" aria-label="Close">${IC.close}</button>
            </div>
            <div class="sheet-body">
              <div class="field-group">
                <label class="field-label" for="new-task-title-${device}">Task title</label>
                <input id="new-task-title-${device}" class="text-input" type="text" placeholder="e.g. TSK-14 Push session stream" value="${esc(state.newTaskTitle)}" data-input="new-task-title" />
              </div>

              <div class="field-group">
                <span class="field-label">Project</span>
                <div class="project-pills">
                  ${DATA.projects.map((p) => `
                    <button class="project-pill ${state.newTaskProject === p.id ? "is-picked" : ""}" data-action="pick-task-project" data-project-id="${esc(p.id)}">${esc(p.name)}</button>
                  `).join("")}
                </div>
              </div>

              <button class="toggle-row" data-action="toggle-worktree" role="switch" aria-checked="${state.newTaskWorktree}">
                <div style="text-align:left">
                  <div class="toggle-title">Create git worktree</div>
                  <div class="toggle-sub mono">${state.newTaskWorktree ? esc(branchPreview) : "Run directly in project checkout"}</div>
                </div>
                <span class="ios-switch ${state.newTaskWorktree ? "is-on" : ""}">
                  <span class="ios-switch-knob"></span>
                </span>
              </button>

              <button class="btn-primary" data-action="confirm-new-task" data-device="${device}">Create task</button>
            </div>
          </div>
        </div>
      `;
    }

    if (state.activeSheet === "machines") {
      return `
        <div class="sheet-overlay" data-action="close-sheet-backdrop">
          <div class="sheet-card" role="dialog" aria-modal="true" aria-label="Switch machine">
            <div class="sheet-grabber"></div>
            <div class="sheet-head">
              <div class="sheet-title">Machines</div>
              <button class="icon-btn" data-action="close-sheet" aria-label="Close">${IC.close}</button>
            </div>
            <div class="sheet-body">
              <div class="machine-list" style="margin-top:0">
                ${DATA.machines.map((m) => {
                  const isActive = m.id === state.activeMachineId;
                  const dotCls = isActive
                    ? (state.connectionState === "offline" ? "is-offline" : state.connectionState === "revoked" ? "is-revoked" : "")
                    : "is-offline";
                  return `
                    <button class="machine-item" data-action="switch-machine" data-machine-id="${esc(m.id)}">
                      <div class="machine-item-left">
                        <span class="conn-dot ${dotCls}"></span>
                        <div>
                          <div class="machine-item-name">${esc(m.name)}</div>
                          <div class="machine-item-host">${esc(m.host)}</div>
                        </div>
                      </div>
                      <span class="status-tag ${isActive ? "is-working" : "is-cli"}">${isActive ? "Connected" : "Saved"}</span>
                    </button>
                  `;
                }).join("")}
              </div>
              <button class="btn-secondary" data-action="open-pairing" data-device="${device}">${IC.link} Pair another machine</button>
            </div>
          </div>
        </div>
      `;
    }

    return "";
  }

  /* ------------------------------------------------------------------------
     iPhone Screens (Overview, Task, Session, Pairing)
     ------------------------------------------------------------------------ */
  function renderIphoneStatusBarHTML() {
    return `
      <div class="ios-status-iphone">
        <span class="ios-time">18:43</span>
        <div class="ios-island" aria-hidden="true"></div>
        <div class="ios-indicators">
          ${IC.signal}
          ${IC.wifi}
          ${IC.battery}
        </div>
      </div>
    `;
  }

  function renderIphoneOverviewHTML() {
    const m = getMachine(state.activeMachineId);
    const dotCls = state.connectionState === "offline" ? "is-offline" : state.connectionState === "revoked" ? "is-revoked" : "";
    return `
      <div class="nav-bar">
        <div class="nav-left">
          <button class="machine-pill" data-action="open-sheet" data-sheet="machines" data-device="iphone">
            <span class="conn-dot ${dotCls}"></span>
            <span class="machine-name">${esc(m.name)}</span>
            ${IC.chevronDown}
          </button>
        </div>
        <div class="nav-right">
          <button class="icon-btn" data-action="open-sheet" data-sheet="new-task" data-device="iphone" aria-label="New task" title="New task">${IC.plus}</button>
          <button class="icon-btn" data-action="open-pairing" data-device="iphone" aria-label="Pair machine" title="Pair machine">${IC.link}</button>
        </div>
      </div>
      ${renderOverviewContentHTML("iphone")}
      <div class="ios-home-area"><div class="ios-home-pill"></div></div>
    `;
  }

  function renderIphoneTaskHTML() {
    const { project, task } = findTaskById(state.selectedTaskId);
    const sdkSessions = task.sessions.filter((s) => s.mode !== "cli");
    const cliSessions = task.sessions.filter((s) => s.mode === "cli");
    const behindHTML = task.behind > 0 ? `<span class="git-behind">↓${task.behind} behind</span>` : `<span>up to date</span>`;

    return `
      <div class="nav-bar">
        <div class="nav-left">
          <button class="nav-back" data-action="go-overview">${IC.chevronLeft}<span>Projects</span></button>
        </div>
        <div class="nav-right">
          <button class="icon-btn is-accent" data-action="open-sheet" data-sheet="new-session" data-device="iphone" aria-label="New session" title="New session">${IC.plus}</button>
        </div>
      </div>
      <div class="screen-scroll">
        <div class="task-hero">
          <div class="task-hero-project">${esc(project.name)}</div>
          <div class="task-hero-title">${esc(task.title)}</div>
          <div class="worktree-strip">
            <div class="worktree-branch-row">
              ${IC.branch}
              <span class="worktree-branch-text">${esc(task.branch)}</span>
            </div>
            <div class="worktree-meta-row">
              <span>${task.worktree ? "Git worktree" : "Main checkout"}</span>
              <span class="git-stats">
                ${behindHTML}
                <span class="git-add">+${task.added}</span>
                <span class="git-del">−${task.deleted}</span>
              </span>
            </div>
          </div>
        </div>

        <div class="section-head">
          <div class="section-title">
            <span>Sessions</span>
            <span class="count-pill">${sdkSessions.length}</span>
          </div>
        </div>
        <div class="task-session-list">
          ${sdkSessions.map((s) => {
            const ag = getAgent(s.agentId);
            return `
              <button class="task-session-item" data-action="open-session" data-session-id="${esc(s.id)}" data-device="iphone">
                <span class="agent-badge is-lg ${ag.cls}">${ag.glyph}</span>
                <div class="task-session-main">
                  <div class="task-session-top">
                    <span class="task-session-name">${esc(ag.name)}</span>
                    ${statusTagHTML(s.status)}
                  </div>
                  <div class="task-session-summary">${esc(s.waitingReason)}</div>
                  <div class="task-session-foot">
                    <span>${esc(s.updatedAt)}</span>
                    ${s.continuedFromDesktop ? `<span>Started on desktop</span>` : ""}
                  </div>
                </div>
              </button>
            `;
          }).join("")}
        </div>

        ${cliSessions.length ? `
          <div class="section-head">
            <div class="section-title">Terminal sessions (read-only)</div>
          </div>
          <div class="task-session-list">
            ${cliSessions.map((s) => {
              const ag = getAgent(s.agentId);
              return `
                <div class="task-session-item is-cli-item">
                  <span class="agent-badge is-lg agent-cli">${IC.terminal}</span>
                  <div class="task-session-main">
                    <div class="task-session-top">
                      <span class="task-session-name">${esc(ag.name)}</span>
                      ${statusTagHTML("cli")}
                    </div>
                    <div class="task-session-summary">Running in a terminal on ${esc(s.machineName)}</div>
                    <div class="task-session-foot"><span>${esc(s.updatedAt)}</span><span>Open on desktop to interact</span></div>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        ` : ""}

        <div class="primary-action-bar">
          <button class="btn-primary" data-action="open-sheet" data-sheet="new-session" data-device="iphone">${IC.plus} Start new session</button>
        </div>
      </div>
      <div class="ios-home-area"><div class="ios-home-pill"></div></div>
    `;
  }

  function renderIphoneSessionHTML() {
    const { project, task, session } = findSessionById(state.selectedSessionId);
    const ag = getAgent(session.agentId);
    const backAction = task ? `data-action="open-task" data-task-id="${esc(task.id)}" data-device="iphone"` : `data-action="go-overview"`;
    const backLabel = task ? "Task" : "Projects";

    return `
      <div class="nav-bar">
        <div class="nav-left">
          <button class="nav-back" ${backAction}>${IC.chevronLeft}<span>${backLabel}</span></button>
          <button class="nav-title-stack" ${backAction}>
            <span class="nav-title-main">
              <span class="agent-badge is-sm ${ag.cls}">${ag.glyph}</span>
              <span>${esc(ag.name)}</span>
              ${statusTagHTML(session.status)}
            </span>
            <span class="nav-title-sub">${esc(task ? task.title : project.name)}</span>
          </button>
        </div>
        <div class="nav-right">
          <button class="icon-btn" data-action="toggle-interrupted" data-session-id="${esc(session.id)}" aria-label="Toggle interrupted state" title="Toggle interrupted state">${IC.dots}</button>
        </div>
      </div>
      ${state.connectionState !== "normal" ? `<div class="screen-scroll">${renderConnectionErrorHTML()}</div>` : renderSessionBodyHTML(session)}
      ${state.connectionState === "normal" ? renderComposerHTML(session, "iphone") : ""}
      <div class="ios-home-area ${state.connectionState === "normal" ? "is-well" : ""}"><div class="ios-home-pill"></div></div>
    `;
  }

  function renderIphonePairingHTML() {
    const isQr = state.pairingTab === "qr";
    return `
      <div class="nav-bar">
        <div class="nav-left">
          <button class="nav-back" data-action="go-overview">${IC.chevronLeft}<span>Overview</span></button>
          <div class="nav-title-stack">
            <span class="nav-title-main">Pair machine</span>
          </div>
        </div>
      </div>
      <div class="screen-scroll">
        <div class="screen-pad">
          <div class="pair-tabs" role="tablist">
            <button class="pair-tab ${isQr ? "is-active" : ""}" role="tab" aria-selected="${isQr}" data-action="pair-tab" data-tab="qr">Scan QR</button>
            <button class="pair-tab ${!isQr ? "is-active" : ""}" role="tab" aria-selected="${!isQr}" data-action="pair-tab" data-tab="manual">Enter code</button>
          </div>

          ${isQr ? `
            <div class="qr-finder">
              <div class="qr-reticle" aria-hidden="true">
                <span class="qr-corner qr-c-tl"></span>
                <span class="qr-corner qr-c-tr"></span>
                <span class="qr-corner qr-c-bl"></span>
                <span class="qr-corner qr-c-br"></span>
                <svg width="96" height="96" viewBox="0 0 96 96" fill="none" style="color:var(--tf-ink-2)">
                  <rect x="8" y="8" width="26" height="26" rx="3" stroke="currentColor" stroke-width="4"/>
                  <rect x="16" y="16" width="10" height="10" rx="1" fill="currentColor"/>
                  <rect x="62" y="8" width="26" height="26" rx="3" stroke="currentColor" stroke-width="4"/>
                  <rect x="70" y="16" width="10" height="10" rx="1" fill="currentColor"/>
                  <rect x="8" y="62" width="26" height="26" rx="3" stroke="currentColor" stroke-width="4"/>
                  <rect x="16" y="70" width="10" height="10" rx="1" fill="currentColor"/>
                  <rect x="44" y="12" width="8" height="8" fill="currentColor"/>
                  <rect x="44" y="28" width="8" height="16" fill="currentColor"/>
                  <rect x="12" y="44" width="16" height="8" fill="currentColor"/>
                  <rect x="36" y="52" width="16" height="8" fill="currentColor"/>
                  <rect x="60" y="44" width="12" height="12" fill="currentColor"/>
                  <rect x="78" y="44" width="8" height="20" fill="currentColor"/>
                  <rect x="46" y="68" width="12" height="18" fill="currentColor"/>
                  <rect x="66" y="66" width="20" height="8" fill="currentColor"/>
                  <rect x="66" y="80" width="8" height="8" fill="currentColor"/>
                </svg>
              </div>
              <div class="qr-hint">Open Taskflow on your Mac or Linux box, choose Settings then Mobile Companion, and point the camera at the QR code.</div>
              <button class="btn-primary" data-action="complete-pairing">Simulate QR scan</button>
            </div>
          ` : `
            <div class="form-stack">
              <div class="field-group">
                <label class="field-label" for="pair-host">Tailscale hostname</label>
                <input id="pair-host" class="text-input is-mono" type="text" value="${esc(state.pairHost)}" data-input="pair-host" />
              </div>
              <div class="field-group">
                <label class="field-label" for="pair-code">Pairing code</label>
                <input id="pair-code" class="text-input is-mono" type="text" value="${esc(state.pairCode)}" data-input="pair-code" />
              </div>
              <button class="btn-primary" data-action="complete-pairing">Pair machine</button>
            </div>
          `}

          <div class="section-head" style="padding:20px 0 6px">
            <div class="section-title">Saved machines</div>
          </div>
          <div class="machine-list">
            ${DATA.machines.map((m) => {
              const isActive = m.id === state.activeMachineId && state.connectionState === "normal";
              return `
                <button class="machine-item" data-action="switch-machine" data-machine-id="${esc(m.id)}">
                  <div class="machine-item-left">
                    <span class="conn-dot ${isActive ? "" : "is-offline"}"></span>
                    <div>
                      <div class="machine-item-name">${esc(m.name)}</div>
                      <div class="machine-item-host">${esc(m.host)}</div>
                    </div>
                  </div>
                  <span class="status-tag ${isActive ? "is-working" : "is-cli"}">${isActive ? m.latency : "Saved"}</span>
                </button>
              `;
            }).join("")}
          </div>
        </div>
      </div>
      <div class="ios-home-area"><div class="ios-home-pill"></div></div>
    `;
  }

  function renderIphone() {
    const root = document.getElementById("iphone-root");
    let screenHTML = "";
    if (state.iphoneScreen === "task") screenHTML = renderIphoneTaskHTML();
    else if (state.iphoneScreen === "session") screenHTML = renderIphoneSessionHTML();
    else if (state.iphoneScreen === "pairing") screenHTML = renderIphonePairingHTML();
    else screenHTML = renderIphoneOverviewHTML();

    root.innerHTML = `
      ${renderIphoneStatusBarHTML()}
      ${renderAlertBannerHTML()}
      ${screenHTML}
      ${renderSheetHTML("iphone")}
    `;
  }

  /* ------------------------------------------------------------------------
     iPad Two-Pane Landscape Layout (1366 × 1024)
     ------------------------------------------------------------------------ */
  function renderIpad() {
    const root = document.getElementById("ipad-root");
    const m = getMachine(state.activeMachineId);
    const other = DATA.machines.find((x) => x.id !== m.id) || DATA.machines[0];
    const dotCls = state.connectionState === "offline" ? "is-offline" : state.connectionState === "revoked" ? "is-revoked" : "";
    const { project, task, session } = findSessionById(state.selectedSessionId);
    const ag = getAgent(session.agentId);

    const detailHeaderHTML = `
      <div class="ipad-detail-header">
        <div class="ipad-detail-title">
          <span class="agent-badge is-lg ${ag.cls}">${ag.glyph}</span>
          <div style="min-width:0">
            <div style="display:flex;align-items:center;gap:10px">
              <span class="ipad-detail-h1">${esc(task ? task.title : project.name)}</span>
              <span class="ipad-detail-agent">${esc(ag.name)}</span>
              ${statusTagHTML(session.status)}
            </div>
            <div class="ipad-detail-meta">
              <span class="mono">${esc(project.name)}</span>
              ${task ? `<span class="mono">${esc(task.branch)}</span>` : `<span>Project session</span>`}
              ${task ? `<span class="git-stats">${task.behind > 0 ? `<span class="git-behind">↓${task.behind}</span>` : ""}<span class="git-add">+${task.added}</span><span class="git-del">−${task.deleted}</span></span>` : ""}
            </div>
          </div>
        </div>
        <div class="ipad-detail-actions">
          <button class="btn-secondary" data-action="open-sheet" data-sheet="new-session" data-device="ipad">${IC.plus} New session</button>
          <button class="icon-btn" data-action="toggle-interrupted" data-session-id="${esc(session.id)}" title="Toggle interrupted state" aria-label="Toggle interrupted state">${IC.dots}</button>
        </div>
      </div>
    `;

    root.innerHTML = `
      <div class="ios-status-ipad">
        <span>18:43 &nbsp; Wed Dec 16</span>
        <span class="ios-indicators">${IC.wifi} 100% ${IC.battery}</span>
      </div>
      ${renderAlertBannerHTML()}
      <div class="ipad-split">
        <aside class="ipad-rail" aria-label="Projects and sessions">
          <div class="nav-bar is-rail">
            <div class="nav-left">
              <button class="machine-pill" data-action="open-sheet" data-sheet="machines" data-device="ipad">
                <span class="conn-dot ${dotCls}"></span>
                <span class="machine-name">${esc(m.name)}</span>
                ${IC.chevronDown}
              </button>
            </div>
            <div class="nav-right">
              <button class="icon-btn" data-action="open-sheet" data-sheet="new-task" data-device="ipad" aria-label="New task" title="New task">${IC.plus}</button>
              <button class="icon-btn" data-action="open-pairing" data-device="ipad" aria-label="Pair machine" title="Pair machine">${IC.link}</button>
            </div>
          </div>
          ${renderOverviewContentHTML("ipad")}
          <div class="rail-footer">
            <button class="rail-footer-btn" data-action="switch-machine" data-machine-id="${esc(other.id)}">
              ${IC.server}
              <span>${esc(other.name)}</span>
            </button>
            <button class="rail-footer-btn" data-action="open-pairing" data-device="ipad">
              ${IC.link}
              <span>Pair</span>
            </button>
          </div>
        </aside>

        <section class="ipad-detail" aria-label="Active session">
          ${detailHeaderHTML}
          ${state.connectionState !== "normal"
            ? `<div class="screen-scroll"><div style="max-width:520px;margin:48px auto">${renderConnectionErrorHTML()}</div></div>`
            : `${renderSessionBodyHTML(session)}${renderComposerHTML(session, "ipad")}`}
        </section>
      </div>
      <div class="ios-home-ipad" aria-hidden="true"></div>
      ${renderSheetHTML("ipad")}
    `;
  }

  /* ------------------------------------------------------------------------
     Responsive Fit Scaling (keeps exact 390×844 and 1366×1024 internals)
     ------------------------------------------------------------------------ */
  function updateDeviceScaling() {
    const vw = window.innerWidth - 48;

    const specs = [
      { id: "iphone", w: 414, h: 868 },
      { id: "ipad", w: 1394, h: 1052 }
    ];

    for (const sp of specs) {
      const wrap = document.getElementById(`wrap-${sp.id}`);
      const box = document.getElementById(`scale-${sp.id}`);
      if (!wrap || !box) continue;

      let scale = 1;
      if (state.fitScale) {
        if (sp.id === "ipad") {
          const maxW = Math.max(320, vw);
          const maxH = Math.max(460, window.innerHeight - 180);
          scale = Math.min(1, maxW / sp.w, maxH / sp.h);
        } else {
          const maxW = Math.max(300, vw);
          const maxH = Math.max(460, window.innerHeight - 180);
          scale = Math.min(1, maxW / sp.w, maxH / sp.h);
        }
      }

      box.style.transform = `scale(${scale})`;
      wrap.style.width = `${Math.round(sp.w * scale)}px`;
      wrap.style.height = `${Math.round(sp.h * scale)}px`;
    }
  }

  /* ------------------------------------------------------------------------
     Toolbar State Synchronization
     ------------------------------------------------------------------------ */
  function syncToolbarButtons() {
    document.querySelectorAll("[data-layout]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.layout === state.layout);
    });
    const stage = document.getElementById("stage");
    stage.className = `stage mode-${state.layout}`;

    const scaleBtn = document.getElementById("scale-toggle");
    scaleBtn.textContent = state.fitScale ? "Fit" : "1:1";
    scaleBtn.classList.toggle("is-active", state.fitScale);

    document.querySelectorAll("[data-screen]").forEach((b) => {
      b.classList.toggle("is-active", !state.activeSheet && b.dataset.screen === state.iphoneScreen);
    });
    document.querySelectorAll(".studio-controls [data-sheet]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.sheet === state.activeSheet);
    });
    syncSimButtons();
  }

  function syncSimButtons() {
    const { session } = findSessionById(state.selectedSessionId);
    const sim = state.connectionState !== "normal"
      ? state.connectionState
      : (session && session.status === "interrupted" ? "interrupted" : "normal");

    document.querySelectorAll("[data-sim]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.sim === sim);
    });

    const bannerBtn = document.getElementById("banner-toggle");
    bannerBtn.classList.toggle("is-active", !!state.banner);
  }

  /* ------------------------------------------------------------------------
     Event Delegation
     ------------------------------------------------------------------------ */
  function handleAction(el, e) {
    const action = el.dataset.action;
    if (!action) return;

    if (action === "toggle-project") {
      const pid = el.dataset.projectId;
      state.collapsedProjects[pid] = !state.collapsedProjects[pid];
      render();
      return;
    }

    if (action === "open-task") {
      state.selectedTaskId = el.dataset.taskId;
      if (el.dataset.device === "iphone") {
        state.iphoneScreen = "task";
      } else {
        const { task } = findTaskById(state.selectedTaskId);
        const firstSdk = task.sessions.find((s) => s.mode !== "cli");
        if (firstSdk) state.selectedSessionId = firstSdk.id;
      }
      render();
      return;
    }

    if (action === "open-session") {
      clearInterruptTimer();
      state.selectedSessionId = el.dataset.sessionId;
      const found = findSessionById(state.selectedSessionId);
      if (found.task) state.selectedTaskId = found.task.id;
      if (el.dataset.device === "iphone") {
        state.iphoneScreen = "session";
      }
      render();
      return;
    }

    if (action === "go-overview") {
      state.iphoneScreen = "overview";
      render();
      return;
    }

    if (action === "open-pairing") {
      state.activeSheet = null;
      state.iphoneScreen = "pairing";
      if (el.dataset.device === "ipad") {
        state.activeSheet = "machines";
        state.sheetTargetDevice = "ipad";
      }
      render();
      return;
    }

    if (action === "open-sheet") {
      state.activeSheet = el.dataset.sheet;
      state.sheetTargetDevice = el.dataset.device || "both";
      render();
      return;
    }

    if (action === "close-sheet") {
      state.activeSheet = null;
      render();
      return;
    }

    if (action === "close-sheet-backdrop") {
      if (e.target === el) {
        state.activeSheet = null;
        render();
      }
      return;
    }

    if (action === "toggle-worklog") {
      const { session } = findSessionById(el.dataset.sessionId);
      const wlId = el.dataset.worklogId;
      for (const turn of session.turns || []) {
        if (turn.worklog && turn.worklog.id === wlId) turn.worklog.expanded = !turn.worklog.expanded;
        if (turn.worklog2 && turn.worklog2.id === wlId) turn.worklog2.expanded = !turn.worklog2.expanded;
      }
      render();
      return;
    }

    if (action === "resolve-approval") {
      const { session } = findSessionById(el.dataset.sessionId);
      const apprId = el.dataset.approvalId;
      const choice = el.dataset.choice;
      for (const turn of session.turns || []) {
        if (turn.approval && turn.approval.id === apprId) {
          turn.approval.resolved = choice;
          if (choice === "Denied") {
            session.status = "working";
            session.waitingReason = "Handling denied command";
          } else {
            session.status = "working";
            session.waitingReason = "Running bun test packages/backend";
            session.streaming = true;
          }
        }
      }
      render();
      return;
    }

    if (action === "pick-question") {
      const { session } = findSessionById(el.dataset.sessionId);
      const qId = el.dataset.questionId;
      const optId = el.dataset.optionId;
      for (const turn of session.turns || []) {
        if (turn.question && turn.question.id === qId) {
          turn.question.selected = optId;
        }
      }
      render();
      return;
    }

    if (action === "submit-question") {
      const { session } = findSessionById(el.dataset.sessionId);
      const qId = el.dataset.questionId;
      for (const turn of session.turns || []) {
        if (turn.question && turn.question.id === qId) {
          if (!turn.question.selected) turn.question.selected = turn.question.options[0].id;
          turn.question.answered = true;
          if (session.askType === "question") {
            session.status = "working";
            session.waitingReason = "Applying answer";
          }
        }
      }
      render();
      return;
    }

    if (action === "resolve-plan") {
      const { session } = findSessionById(el.dataset.sessionId);
      const planId = el.dataset.planId;
      const choice = el.dataset.choice;
      for (const turn of session.turns || []) {
        if (turn.plan && turn.plan.id === planId) {
          turn.plan.resolved = choice;
          if (session.askType === "plan") {
            session.status = "working";
            session.waitingReason = choice === "Plan approved" ? "Implementing plan" : "Revising plan";
          }
        }
      }
      render();
      return;
    }

    if (action === "interrupt-session") {
      beginInterrupt();
      return;
    }

    if (action === "fast-forward-interrupt") {
      fastForwardInterrupt();
      return;
    }

    if (action === "cancel-interrupt") {
      clearInterruptTimer();
      render();
      return;
    }

    if (action === "force-stop") {
      executeForceStop();
      return;
    }

    if (action === "toggle-interrupted") {
      clearInterruptTimer();
      const { session } = findSessionById(el.dataset.sessionId);
      if (session.status === "interrupted") {
        session.status = "working";
        session.streaming = true;
        session.waitingReason = "Resumed session";
      } else {
        session.status = "interrupted";
        session.streaming = false;
        session.waitingReason = "Session interrupted";
      }
      render();
      return;
    }

    if (action === "resume-session") {
      const { session } = findSessionById(el.dataset.sessionId);
      session.status = "working";
      session.streaming = true;
      session.waitingReason = "Resuming from checkpoint";
      render();
      return;
    }

    if (action === "close-session") {
      if (el.dataset.device === "iphone") {
        state.iphoneScreen = "task";
      } else {
        state.selectedSessionId = "sess-claude-11";
      }
      render();
      return;
    }

    if (action === "send-message") {
      const sid = el.dataset.sessionId;
      const text = (state.draftBySession[sid] || "").trim();
      if (!text) return;
      const { session } = findSessionById(sid);
      session.turns = session.turns || [];
      session.turns.push({ kind: "user", time: "18:44", text });
      session.turns.push({
        kind: "assistant",
        time: "18:44",
        lead: "Got it — checking the worktree files and running that now.",
        streamingTail: "Inspecting affected modules"
      });
      session.status = "working";
      session.streaming = true;
      session.waitingReason = "Working on your reply";
      state.draftBySession[sid] = "";
      render();
      return;
    }

    if (action === "pick-agent") {
      state.newSessionAgent = el.dataset.agentId;
      render();
      return;
    }

    if (action === "confirm-new-session") {
      const { task } = findTaskById(state.selectedTaskId);
      const ag = getAgent(state.newSessionAgent);
      const newSess = {
        id: `sess-${ag.id}-${Date.now()}`,
        agentId: ag.id,
        mode: "sdk",
        status: "starting",
        waitingReason: "Starting session in worktree…",
        updatedAt: "Just now",
        continuedFromDesktop: false,
        streaming: false,
        turns: [
          {
            kind: "assistant",
            time: "18:44",
            lead: `Started a fresh ${ag.name} session in <code class="inline-code">${esc(task.branch)}</code>. What should we tackle?`
          }
        ]
      };
      task.sessions.unshift(newSess);
      state.selectedSessionId = newSess.id;
      state.activeSheet = null;
      if (el.dataset.device === "iphone") {
        state.iphoneScreen = "session";
      }
      render();
      return;
    }

    if (action === "pick-task-project") {
      state.newTaskProject = el.dataset.projectId;
      render();
      return;
    }

    if (action === "toggle-worktree") {
      state.newTaskWorktree = !state.newTaskWorktree;
      render();
      return;
    }

    if (action === "confirm-new-task") {
      const title = state.newTaskTitle.trim() || "TSK-14 Stream session events";
      const proj = DATA.projects.find((p) => p.id === state.newTaskProject) || DATA.projects[0];
      const newTask = {
        id: `tsk-${Date.now()}`,
        projectId: proj.id,
        title,
        branch: state.newTaskWorktree ? slugifyBranch(title) : "main",
        worktree: state.newTaskWorktree,
        behind: 0,
        added: 0,
        deleted: 0,
        sessions: []
      };
      proj.tasks.unshift(newTask);
      state.selectedTaskId = newTask.id;
      state.newTaskTitle = "";
      state.activeSheet = null;
      if (el.dataset.device === "iphone") {
        state.iphoneScreen = "task";
      }
      render();
      return;
    }

    if (action === "switch-machine") {
      state.activeMachineId = el.dataset.machineId;
      state.connectionState = "normal";
      state.activeSheet = null;
      if (state.iphoneScreen === "pairing") state.iphoneScreen = "overview";
      render();
      return;
    }

    if (action === "retry-connect") {
      state.connectionState = "normal";
      render();
      return;
    }

    if (action === "go-repair") {
      state.connectionState = "normal";
      state.iphoneScreen = "pairing";
      render();
      return;
    }

    if (action === "pair-tab") {
      state.pairingTab = el.dataset.tab;
      render();
      return;
    }

    if (action === "complete-pairing") {
      state.connectionState = "normal";
      state.iphoneScreen = "overview";
      state.banner = {
        kind: "done",
        title: `Paired with ${getMachine(state.activeMachineId).name}`,
        sub: "Tailscale tunnel active, 4 running sessions synced",
        sessionId: "sess-claude-11"
      };
      render();
      return;
    }

    if (action === "banner-dismiss") {
      state.banner = null;
      render();
      return;
    }

    if (action === "banner-open") {
      state.selectedSessionId = el.dataset.sessionId;
      state.iphoneScreen = "session";
      state.banner = null;
      render();
      return;
    }
  }

  function bindGlobalEvents() {
    document.body.addEventListener("click", (e) => {
      // Studio bar controls
      const layoutBtn = e.target.closest("[data-layout]");
      if (layoutBtn) {
        state.layout = layoutBtn.dataset.layout;
        syncToolbarButtons();
        updateDeviceScaling();
        return;
      }

      if (e.target.closest("#scale-toggle")) {
        state.fitScale = !state.fitScale;
        syncToolbarButtons();
        updateDeviceScaling();
        return;
      }

      const screenBtn = e.target.closest(".studio-controls [data-screen]");
      if (screenBtn) {
        state.activeSheet = null;
        state.iphoneScreen = screenBtn.dataset.screen;
        render();
        return;
      }

      const sheetBtn = e.target.closest(".studio-controls [data-sheet]");
      if (sheetBtn) {
        state.activeSheet = state.activeSheet === sheetBtn.dataset.sheet ? null : sheetBtn.dataset.sheet;
        state.sheetTargetDevice = "both";
        render();
        return;
      }

      const simBtn = e.target.closest("[data-sim]");
      if (simBtn) {
        const sim = simBtn.dataset.sim;
        clearInterruptTimer();
        if (sim === "normal") {
          state.connectionState = "normal";
          const { session } = findSessionById(state.selectedSessionId);
          if (session && session.status === "interrupted") {
            session.status = "waiting";
            session.streaming = true;
          }
        } else if (sim === "offline" || sim === "revoked") {
          state.connectionState = sim;
          state.activeSheet = null;
          if (state.iphoneScreen === "pairing") state.iphoneScreen = "overview";
        } else if (sim === "interrupted") {
          state.connectionState = "normal";
          state.selectedSessionId = "sess-claude-pen";
          state.selectedTaskId = "tsk-pen-fit";
          state.iphoneScreen = "session";
          const { session } = findSessionById("sess-claude-pen");
          session.status = "interrupted";
        }
        render();
        return;
      }

      if (e.target.closest("#banner-toggle")) {
        if (state.banner) {
          state.banner = null;
        } else {
          state.banner = {
            kind: "waiting",
            title: "OpenCode is waiting for you",
            sub: "Fix FSEvents hang on wake: debounce window question",
            sessionId: "sess-opencode-fs"
          };
        }
        render();
        return;
      }

      // In-device interactive actions
      const actionEl = e.target.closest("[data-action]");
      if (actionEl) {
        handleAction(actionEl, e);
      }
    });

    document.body.addEventListener("input", (e) => {
      const kind = e.target.dataset.input;
      if (!kind) return;
      if (kind === "composer") {
        const sid = e.target.dataset.sessionId;
        state.draftBySession[sid] = e.target.value;
        // Toggle Send vs Interrupt button without losing input focus
        const dock = e.target.closest(".composer-dock");
        const btn = dock && dock.querySelector(".composer-btn");
        if (btn && e.target.value.trim()) {
          btn.className = "composer-btn is-send";
          btn.dataset.action = "send-message";
          btn.dataset.sessionId = sid;
          btn.innerHTML = `${IC.send} Send`;
        }
      } else if (kind === "new-task-title") {
        state.newTaskTitle = e.target.value;
        const preview = e.target.closest(".sheet-body")?.querySelector(".toggle-sub");
        if (preview && state.newTaskWorktree) {
          preview.textContent = slugifyBranch(state.newTaskTitle);
        }
      } else if (kind === "pair-host") {
        state.pairHost = e.target.value;
      } else if (kind === "pair-code") {
        state.pairCode = e.target.value;
      }
    });

    window.addEventListener("resize", updateDeviceScaling);
  }

  function render() {
    renderIphone();
    renderIpad();
    syncToolbarButtons();
    updateDeviceScaling();
  }

  /* ------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */
  initThemeControls();
  applyTheme(state.themeId);
  bindGlobalEvents();
  render();
})();

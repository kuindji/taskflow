(() => {
    "use strict";

    const root = document.documentElement;
    const grid = document.getElementById("wbGrid");
    const stages = Array.from(document.querySelectorAll(".wb-stage"));
    const viewButtons = Array.from(document.querySelectorAll("[data-view]"));
    const themeButtons = Array.from(document.querySelectorAll("[data-theme-pick]"));

    /* ── Workbench View & Surface Theme Switching ──────────────────────── */

    function setActiveView(view) {
        viewButtons.forEach((btn) => {
            btn.setAttribute("aria-pressed", String(btn.dataset.view === view));
        });
        const isFocus = view !== "all";
        grid.classList.toggle("is-focus", isFocus);
        stages.forEach((stage) => {
            const matches = view === "all" || stage.dataset.screen === view;
            stage.classList.toggle("is-hidden", !matches);
            const focusBtn = stage.querySelector(".wb-focus-btn");
            if (focusBtn) {
                focusBtn.textContent = isFocus ? "Show all 5" : "Focus";
            }
        });
    }

    viewButtons.forEach((btn) => {
        btn.addEventListener("click", () => setActiveView(btn.dataset.view || "all"));
    });

    document.querySelectorAll("[data-focus]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const target = btn.dataset.focus || "all";
            const isAlreadyFocused =
                grid.classList.contains("is-focus") &&
                !document
                    .querySelector(`.wb-stage[data-screen="${target}"]`)
                    ?.classList.contains("is-hidden");
            setActiveView(isAlreadyFocused ? "all" : target);
        });
    });

    document.querySelectorAll("[data-jump-screen]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const target = btn.dataset.jumpScreen;
            if (!target) return;
            if (grid.classList.contains("is-focus")) {
                setActiveView(target);
            } else {
                const el = document.querySelector(`.wb-stage[data-screen="${target}"]`);
                el?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
            }
        });
    });

    themeButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            const theme = btn.dataset.themePick || "oled-slate";
            root.setAttribute("data-theme", theme);
            themeButtons.forEach((b) =>
                b.setAttribute("aria-pressed", String(b.dataset.themePick === theme)),
            );
        });
    });

    /* ── Screen 1: Pair ────────────────────────────────────────────────── */

    const pairAutoPanel = document.getElementById("pairAutoPanel");
    const pairManualForm = document.getElementById("pairManualForm");
    const pairErrorBox = document.getElementById("pairErrorBox");
    const pairSuccessBox = document.getElementById("pairSuccessBox");
    const pairCodeInput = document.getElementById("pairCodeInput");
    const pairModeChips = Array.from(document.querySelectorAll("[data-pair-mode]"));

    function setPairMode(mode) {
        pairModeChips.forEach((c) =>
            c.setAttribute("aria-pressed", String(c.dataset.pairMode === mode)),
        );
        pairSuccessBox.classList.add("tf-hidden");
        if (mode === "auto") {
            pairAutoPanel.classList.remove("tf-hidden");
            pairManualForm.classList.add("tf-hidden");
            pairErrorBox.classList.add("tf-hidden");
        } else if (mode === "manual") {
            pairAutoPanel.classList.add("tf-hidden");
            pairManualForm.classList.remove("tf-hidden");
            pairErrorBox.classList.add("tf-hidden");
        } else {
            pairAutoPanel.classList.add("tf-hidden");
            pairManualForm.classList.remove("tf-hidden");
            pairErrorBox.classList.remove("tf-hidden");
        }
    }

    pairModeChips.forEach((chip) => {
        chip.addEventListener("click", () => setPairMode(chip.dataset.pairMode || "auto"));
    });

    document.getElementById("pairSwitchManualBtn")?.addEventListener("click", () => {
        setPairMode("manual");
        pairCodeInput?.focus();
    });

    pairManualForm?.addEventListener("submit", (event) => {
        event.preventDefault();
        const code = pairCodeInput.value.trim();
        if (!code || code.toLowerCase().includes("expired")) {
            pairErrorBox.classList.remove("tf-hidden");
            pairSuccessBox.classList.add("tf-hidden");
            return;
        }
        pairErrorBox.classList.add("tf-hidden");
        pairSuccessBox.classList.remove("tf-hidden");
    });

    /* ── Screen 2: Home + New Task Sheet ───────────────────────────────── */

    const homeBgContent = document.getElementById("homeBgContent");
    const homeConnPill = document.getElementById("homeConnPill");
    const homeConnDot = document.getElementById("homeConnDot");
    const homeConnLabel = document.getElementById("homeConnLabel");
    const homeConnChip = document.querySelector("[data-home-conn]");
    const homeSearchInput = document.getElementById("homeSearchInput");
    const homeFailedBanner = document.getElementById("homeFailedWorktreeBanner");
    const homeUseMainBtn = document.getElementById("homeUseMainBtn");
    const newTaskSheet = document.getElementById("newTaskSheet");
    const openNewTaskBtn = document.getElementById("openNewTaskBtn");
    const ntTitleInput = document.getElementById("ntTitle");
    const homeStateChips = Array.from(document.querySelectorAll("[data-home-state]"));
    let homeReconnecting = false;

    const DEFAULT_FAILED_WT_TITLE = 'Worktree setup failed for "Add push alerts"';
    const DEFAULT_FAILED_WT_BODY =
        "Init command exited with code 1 (bun install). Auto-start was cancelled so the session does not run in the wrong directory.";

    function resetFailedWorktreeBanner(taskName) {
        homeFailedBanner.querySelector(".home-banner-error-title").textContent = taskName
            ? `Worktree setup failed for "${taskName}"`
            : DEFAULT_FAILED_WT_TITLE;
        homeFailedBanner.querySelector(".home-banner-error-body").textContent =
            DEFAULT_FAILED_WT_BODY;
        homeUseMainBtn?.classList.remove("tf-hidden");
    }

    function setHomeConnection(reconnecting) {
        homeReconnecting = reconnecting;
        homeConnPill.classList.toggle("is-reconnecting", reconnecting);
        homeConnDot.className = reconnecting ? "tf-dot tf-dot-attention" : "tf-dot tf-dot-live";
        homeConnLabel.textContent = reconnecting ? "Reconnecting..." : "Connected";
        homeConnChip?.setAttribute("aria-pressed", String(reconnecting));
    }

    homeConnPill?.addEventListener("click", () => setHomeConnection(!homeReconnecting));
    homeConnChip?.addEventListener("click", () => setHomeConnection(!homeReconnecting));

    function setHomeState(state, opts = {}) {
        const wasSheetOpen = !newTaskSheet.classList.contains("tf-hidden");
        const openSheet = state === "new-task";
        homeStateChips.forEach((c) =>
            c.setAttribute("aria-pressed", String(c.dataset.homeState === state)),
        );
        newTaskSheet.classList.toggle("tf-hidden", !openSheet);
        if (homeBgContent) {
            homeBgContent.inert = openSheet;
        }
        if (state === "failed-wt") {
            resetFailedWorktreeBanner(opts.failedTaskName);
            homeFailedBanner.classList.remove("tf-hidden");
        } else {
            homeFailedBanner.classList.add("tf-hidden");
        }
        if (openSheet && opts.manageFocus !== false) {
            ntTitleInput?.focus();
        } else if (wasSheetOpen && !openSheet && opts.restoreFocus) {
            openNewTaskBtn?.focus();
        }
    }

    homeStateChips.forEach((chip) => {
        chip.addEventListener("click", () =>
            setHomeState(chip.dataset.homeState || "list", { manageFocus: false }),
        );
    });

    openNewTaskBtn?.addEventListener("click", () => {
        setHomeState("new-task", { manageFocus: true });
    });
    document.getElementById("closeNewTaskBtn")?.addEventListener("click", () => {
        setHomeState("list", { restoreFocus: true });
    });
    newTaskSheet?.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            setHomeState("list", { restoreFocus: true });
        }
    });
    document.getElementById("homeDismissWtBtn")?.addEventListener("click", () => {
        setHomeState("list");
    });
    homeUseMainBtn?.addEventListener("click", () => {
        homeFailedBanner.querySelector(".home-banner-error-title").textContent =
            "Switched task to main checkout";
        homeFailedBanner.querySelector(".home-banner-error-body").textContent =
            "Ready to start a new SDK session in project.path.";
        homeUseMainBtn.classList.add("tf-hidden");
    });

    // Live search filtering
    homeSearchInput?.addEventListener("input", () => {
        const q = homeSearchInput.value.trim().toLowerCase();
        const groups = document.querySelectorAll("#homeListContainer .home-group");
        groups.forEach((group) => {
            const rows = Array.from(group.querySelectorAll(".home-row"));
            let visibleCount = 0;
            rows.forEach((row) => {
                const hay = (row.dataset.search || row.textContent || "").toLowerCase();
                const show = !q || hay.includes(q);
                row.classList.toggle("tf-hidden", !show);
                if (show) visibleCount += 1;
            });
            group.classList.toggle("tf-hidden", visibleCount === 0);
        });
    });

    // Clicking a Home task row jumps to Workspace chat in Focus view
    document.querySelectorAll('[data-open-chat="true"]').forEach((row) => {
        row.addEventListener("click", () => {
            if (grid.classList.contains("is-focus")) {
                setActiveView("chat");
            } else {
                document
                    .querySelector('.wb-stage[data-screen="chat"]')
                    ?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
            }
        });
    });

    // New Task toggles
    const ntWorktreeSwitch = document.getElementById("ntWorktreeSwitch");
    const ntWorktreeDesc = document.getElementById("ntWorktreeDesc");
    const ntAutoStartSwitch = document.getElementById("ntAutoStartSwitch");
    const ntAgentWrap = document.getElementById("ntAgentWrap");

    document.getElementById("ntWorktreeToggle")?.addEventListener("click", () => {
        const next = ntWorktreeSwitch.getAttribute("aria-checked") !== "true";
        ntWorktreeSwitch.setAttribute("aria-checked", String(next));
        ntWorktreeDesc.textContent = next
            ? "Wait for branch and project init before launching"
            : "Start immediately in main project checkout";
    });

    document.getElementById("ntAutoStartToggle")?.addEventListener("click", () => {
        const next = ntAutoStartSwitch.getAttribute("aria-checked") !== "true";
        ntAutoStartSwitch.setAttribute("aria-checked", String(next));
        ntAgentWrap.classList.toggle("tf-hidden", !next);
    });

    document.getElementById("newTaskForm")?.addEventListener("submit", (event) => {
        event.preventDefault();
        const title = ntTitleInput.value.trim();
        if (!title) return;
        const project = document.getElementById("ntProject").value;
        const useWorktree = ntWorktreeSwitch.getAttribute("aria-checked") === "true";
        const autoStart = ntAutoStartSwitch.getAttribute("aria-checked") === "true";

        const slug =
            title
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "")
                .slice(0, 26) || "new-task";

        const targetList =
            project === "thefloorr-app"
                ? document.getElementById("homeListThefloorr")
                : document.getElementById("homeListTaskflow");

        if (targetList) {
            const row = document.createElement("div");
            row.className = "home-row";
            row.style.cursor = "default";
            row.dataset.search = `${title} ${project} task/${slug}`.toLowerCase();

            const dot = document.createElement("span");
            dot.className = autoStart ? "tf-dot tf-dot-working" : "tf-dot tf-dot-live";

            const body = document.createElement("span");
            body.className = "home-row-body";

            const top = document.createElement("span");
            top.className = "home-row-top";
            const titleEl = document.createElement("span");
            titleEl.className = "home-row-title tf-truncate";
            titleEl.textContent = title;
            top.appendChild(titleEl);

            const meta = document.createElement("span");
            meta.className = "home-row-meta";
            const branch = document.createElement("span");
            branch.className = "home-branch tf-truncate";
            branch.textContent = useWorktree ? `task/${slug}` : "main checkout";
            const status = document.createElement("span");
            status.textContent = "Just created";
            meta.append(branch, status);

            body.append(top, meta);

            const right = document.createElement("span");
            right.className = "home-row-right";
            if (autoStart) {
                const count = document.createElement("span");
                count.className = "session-count-pill";
                count.textContent = "1";
                right.appendChild(count);
            }

            row.append(dot, body, right);
            targetList.prepend(row);
        }

        if (useWorktree && title.toLowerCase().includes("fail")) {
            setHomeState("failed-wt", { failedTaskName: title, restoreFocus: true });
        } else {
            setHomeState("list", { restoreFocus: true });
        }
    });

    /* ── Screen 3: Workspace Chat ──────────────────────────────────────── */

    const chatScroller = document.getElementById("chatScroller");
    const chatTimeline = document.getElementById("chatTimeline");

    // Populate inline file_change diff via DOM so HTML formatting never injects leading spaces
    const chatFileChangeDiff = document.getElementById("chatFileChangeDiff");
    if (chatFileChangeDiff) {
        const inlineDiffLines = [
            "@@ -112,6 +112,11 @@ class MobileClient",
            "  if (event.code === 4401) {",
            "-   return this.setUnauthorized();",
            "+   return this.clearAndUnauth();",
            "+ }",
            "+ await this.probeAuthStatus();",
        ];
        inlineDiffLines.forEach((line) => {
            const div = document.createElement("div");
            let cls = "diff-line diff-line-ctx";
            if (line.startsWith("@@")) cls = "diff-line diff-line-hunk";
            else if (line.startsWith("+")) cls = "diff-line diff-line-add";
            else if (line.startsWith("-")) cls = "diff-line diff-line-del";
            div.className = cls;
            div.textContent = line;
            chatFileChangeDiff.appendChild(div);
        });
    }

    // Quick scroll chips
    document.querySelectorAll("[data-chat-jump]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const target = btn.dataset.chatJump;
            if (target === "top") {
                chatScroller.scrollTo({ top: 0, behavior: "smooth" });
            } else if (target === "approval") {
                document
                    .getElementById("chatApprovalCard")
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
            } else if (target === "user-input") {
                document
                    .getElementById("chatUserInputCard")
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
            } else if (target === "plan") {
                document
                    .getElementById("chatPlanCard")
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
            }
        });
    });

    // Optional chat banners (Interrupted / Failed worktree)
    const chatInterruptedBanner = document.getElementById("chatInterruptedBanner");
    const chatFailedWtBanner = document.getElementById("chatFailedWtBanner");
    document.querySelectorAll("[data-chat-banner]").forEach((chip) => {
        chip.addEventListener("click", () => {
            const which = chip.dataset.chatBanner;
            const banner = which === "interrupted" ? chatInterruptedBanner : chatFailedWtBanner;
            const willShow = banner.classList.contains("tf-hidden");
            banner.classList.toggle("tf-hidden", !willShow);
            chip.setAttribute("aria-pressed", String(willShow));
        });
    });
    document.getElementById("chatResumeBtn")?.addEventListener("click", () => {
        chatInterruptedBanner.classList.add("tf-hidden");
        document
            .querySelector('[data-chat-banner="interrupted"]')
            ?.setAttribute("aria-pressed", "false");
    });
    document.getElementById("chatCloseBannerBtn")?.addEventListener("click", () => {
        chatInterruptedBanner.classList.add("tf-hidden");
        document
            .querySelector('[data-chat-banner="interrupted"]')
            ?.setAttribute("aria-pressed", "false");
    });
    document.getElementById("chatUseMainBtn")?.addEventListener("click", () => {
        chatFailedWtBanner.classList.add("tf-hidden");
        document
            .querySelector('[data-chat-banner="failed-wt"]')
            ?.setAttribute("aria-pressed", "false");
    });

    // Session switcher pills (swaps timeline, composer options, interrupt state, and per-session draft)
    const chatTimelineCodex = document.getElementById("chatTimelineCodex");
    const chatComposerModel = document.getElementById("chatComposerModel");
    const chatComposerPerm = document.getElementById("chatComposerPerm");
    const sessionPills = Array.from(document.querySelectorAll("[data-session-pill]"));
    const composerInput = document.getElementById("chatComposerInput");
    const interruptBtn = document.getElementById("chatInterruptBtn");

    const SESSION_COMPOSER = {
        claude: {
            placeholder: "Message Claude...",
            running: true,
            models: [
                { value: "claude-opus-4-6", label: "Opus 4.6" },
                { value: "claude-sonnet-4-6", label: "Sonnet 4.6" },
            ],
            perms: [
                { value: "default", label: "Ask edits" },
                { value: "acceptEdits", label: "Accept edits" },
                { value: "plan", label: "Plan mode" },
            ],
        },
        codex: {
            placeholder: "Message Codex...",
            running: false,
            models: [
                { value: "gpt-5.4", label: "gpt-5.4" },
                { value: "gpt-5.3-codex", label: "gpt-5.3-codex" },
            ],
            perms: [
                { value: "on-request", label: "On request" },
                { value: "untrusted", label: "Untrusted" },
                { value: "never", label: "Full auto" },
            ],
        },
    };

    let activeChatSession = "claude";
    const sessionDrafts = { claude: "", codex: "" };

    function setComposerSelectOptions(selectEl, options) {
        if (!selectEl) return;
        selectEl.replaceChildren();
        options.forEach((opt) => {
            const el = document.createElement("option");
            el.value = opt.value;
            el.textContent = opt.label;
            selectEl.appendChild(el);
        });
    }

    function switchChatSession(sessionId) {
        sessionDrafts[activeChatSession] = composerInput.value;
        activeChatSession = sessionId;
        const cfg = SESSION_COMPOSER[sessionId] || SESSION_COMPOSER.claude;
        sessionPills.forEach((p) =>
            p.setAttribute("aria-selected", String(p.dataset.sessionPill === sessionId)),
        );
        chatTimeline.classList.toggle("tf-hidden", sessionId !== "claude");
        chatTimelineCodex?.classList.toggle("tf-hidden", sessionId !== "codex");
        setComposerSelectOptions(chatComposerModel, cfg.models);
        setComposerSelectOptions(chatComposerPerm, cfg.perms);
        interruptBtn?.classList.toggle("tf-hidden", !cfg.running);
        composerInput.placeholder = cfg.placeholder;
        composerInput.value = sessionDrafts[sessionId] || "";
        chatScroller.scrollTo({ top: 0 });
    }

    sessionPills.forEach((pill) => {
        pill.addEventListener("click", () => {
            switchChatSession(pill.dataset.sessionPill === "codex" ? "codex" : "claude");
        });
    });

    // WorkLog group expand/collapse
    document.querySelectorAll(".worklog-trigger").forEach((trigger) => {
        trigger.addEventListener("click", () => {
            const box = trigger.closest(".worklog-box");
            const items = box?.querySelector(".worklog-items");
            if (!items) return;
            const expanded = trigger.getAttribute("aria-expanded") === "true";
            trigger.setAttribute("aria-expanded", String(!expanded));
            items.classList.toggle("tf-hidden", expanded);
            const label = trigger.querySelector(".worklog-toggle-text");
            if (label) label.textContent = expanded ? "Show" : "Hide";
            const chevron = trigger.querySelector(".tool-glyph-think");
            if (chevron) chevron.textContent = expanded ? "▸" : "▾";
        });
    });

    // Individual tool rows expand/collapse
    document.querySelectorAll("[data-tool-toggle] .tool-head").forEach((head) => {
        head.addEventListener("click", () => {
            const row = head.closest("[data-tool-toggle]");
            const detail = row?.querySelector(".tool-detail");
            if (!detail) return;
            const expanded = head.getAttribute("aria-expanded") === "true";
            head.setAttribute("aria-expanded", String(!expanded));
            detail.classList.toggle("tf-hidden", expanded);
            const rightSpans = head.querySelectorAll(".tool-head-right > span");
            const chevron = rightSpans[rightSpans.length - 1];
            if (chevron && (chevron.textContent === "▾" || chevron.textContent === "▸")) {
                chevron.textContent = expanded ? "▸" : "▾";
            }
        });
    });

    async function copyTextWithFeedback(btn, text) {
        if (!navigator.clipboard?.writeText) {
            btn.textContent = "Unavailable";
            setTimeout(() => {
                btn.textContent = "Copy";
            }, 1400);
            return;
        }
        try {
            await navigator.clipboard.writeText(text);
            btn.textContent = "Copied";
        } catch {
            btn.textContent = "Copy failed";
        }
        setTimeout(() => {
            btn.textContent = "Copy";
        }, 1400);
    }

    // Copy code button feedback
    document.querySelectorAll("[data-copy-code]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const pre = btn.closest(".msg-code-block")?.querySelector(".msg-code-pre");
            void copyTextWithFeedback(btn, pre?.textContent || "");
        });
    });

    // Pending Approval card interactions
    const approvalReasonWrap = document.getElementById("approvalReasonWrap");
    const approvalReasonToggle = document.getElementById("approvalReasonToggle");
    const approvalReasonInput = document.getElementById("approvalReasonInput");
    const approvalMoreBtn = document.getElementById("approvalMoreBtn");
    const approvalPopover = document.getElementById("approvalPopover");
    const approvalActions = document.getElementById("approvalActions");
    const approvalResolved = document.getElementById("approvalResolved");
    const approvalResolvedText = document.getElementById("approvalResolvedText");

    approvalReasonToggle?.addEventListener("click", () => {
        const hidden = approvalReasonWrap.classList.toggle("tf-hidden");
        approvalReasonToggle.textContent = hidden ? "Add deny reason" : "Hide reason";
        if (!hidden) approvalReasonInput?.focus();
    });

    approvalMoreBtn?.addEventListener("click", () => {
        const open = approvalPopover.classList.toggle("tf-hidden");
        approvalMoreBtn.setAttribute("aria-expanded", String(!open));
    });

    document.querySelectorAll("[data-approve-decision]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const label = btn.dataset.approveDecision || "Resolved";
            const reason = approvalReasonInput.value.trim();
            approvalPopover.classList.add("tf-hidden");
            approvalMoreBtn.setAttribute("aria-expanded", "false");
            approvalActions.classList.add("tf-hidden");
            approvalReasonWrap.classList.add("tf-hidden");
            approvalResolved.classList.remove("tf-hidden");
            approvalResolvedText.textContent =
                label === "Denied" && reason ? `Denied: "${reason}"` : `${label}, continuing turn`;
            approvalResolved.style.color =
                label === "Denied" ? "var(--destructive)" : "var(--success)";
        });
    });

    document.getElementById("approvalResetBtn")?.addEventListener("click", () => {
        approvalActions.classList.remove("tf-hidden");
        approvalResolved.classList.add("tf-hidden");
        approvalReasonToggle.textContent = "Add deny reason";
        approvalReasonInput.value = "";
    });

    // Pending User Input card interactions
    const userInputOptBtns = Array.from(document.querySelectorAll("[data-input-opt]"));
    const userInputCustom = document.getElementById("userInputCustom");
    const userInputSubmitWrap = document.getElementById("userInputSubmitWrap");
    const userInputResolved = document.getElementById("userInputResolved");
    const userInputResolvedText = document.getElementById("userInputResolvedText");

    userInputOptBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
            userInputOptBtns.forEach((other) => {
                const selected = other === btn;
                other.setAttribute("aria-pressed", String(selected));
                const radio = other.querySelector(".input-opt-radio");
                if (radio) radio.textContent = selected ? "●" : "";
            });
            userInputCustom.value = "";
        });
    });

    userInputCustom?.addEventListener("input", () => {
        if (userInputCustom.value.trim().length > 0) {
            userInputOptBtns.forEach((other) => {
                other.setAttribute("aria-pressed", "false");
                const radio = other.querySelector(".input-opt-radio");
                if (radio) radio.textContent = "";
            });
        }
    });

    document.getElementById("chatUserInputCard")?.addEventListener("submit", (event) => {
        event.preventDefault();
        const custom = userInputCustom.value.trim();
        const picked = userInputOptBtns.find((b) => b.getAttribute("aria-pressed") === "true")
            ?.dataset.inputOpt;
        const answer = custom || picked || "OLED Slate";
        userInputSubmitWrap.classList.add("tf-hidden");
        userInputResolved.classList.remove("tf-hidden");
        userInputResolvedText.textContent = `Answered: ${answer}`;
    });

    document.getElementById("userInputResetBtn")?.addEventListener("click", () => {
        userInputSubmitWrap.classList.remove("tf-hidden");
        userInputResolved.classList.add("tf-hidden");
    });

    // Proposed Plan card interactions
    const planBody = document.getElementById("planBody");
    const planFade = document.getElementById("planFade");
    const planExpandBtn = document.getElementById("planExpandBtn");
    const planStatusBadge = document.getElementById("planStatusBadge");
    const planActions = document.getElementById("planActions");
    const planFeedbackWrap = document.getElementById("planFeedbackWrap");
    const planFeedbackInput = document.getElementById("planFeedbackInput");

    planExpandBtn?.addEventListener("click", () => {
        const collapsed = planBody.classList.toggle("is-collapsed");
        planFade.classList.toggle("tf-hidden", !collapsed);
        planExpandBtn.textContent = collapsed ? "Expand plan" : "Collapse plan";
    });

    document.getElementById("planCopyBtn")?.addEventListener("click", (event) => {
        const btn = event.currentTarget;
        const planText = planBody?.textContent?.replace(/\s+/g, " ").trim() || "";
        void copyTextWithFeedback(btn, planText);
    });

    document.getElementById("planApproveBtn")?.addEventListener("click", () => {
        planStatusBadge.textContent = "Approved";
        planStatusBadge.className = "decision-badge decision-badge-success";
        planActions.classList.add("tf-hidden");
    });

    document.getElementById("planRejectBtn")?.addEventListener("click", () => {
        planActions.classList.add("tf-hidden");
        planFeedbackWrap.classList.remove("tf-hidden");
        planFeedbackInput?.focus();
    });

    document.getElementById("planCancelFeedbackBtn")?.addEventListener("click", () => {
        planFeedbackWrap.classList.add("tf-hidden");
        planActions.classList.remove("tf-hidden");
    });

    document.getElementById("planSendFeedbackBtn")?.addEventListener("click", () => {
        planFeedbackWrap.classList.add("tf-hidden");
        planStatusBadge.textContent = "Changes requested";
        planStatusBadge.className = "decision-badge decision-badge-warning";
    });

    // Composer Send & Interrupt -> Stopping -> Force Stop escalation
    let forceStopTimer = null;

    interruptBtn?.addEventListener("click", () => {
        const stage = interruptBtn.dataset.stopStage || "idle";
        if (stage === "idle") {
            interruptBtn.dataset.stopStage = "stopping";
            interruptBtn.textContent = "Stopping...";
            // Accelerated preview escalation (2.2s instead of 10s so reviewer can test Force Stop)
            forceStopTimer = setTimeout(() => {
                interruptBtn.dataset.stopStage = "force";
                interruptBtn.textContent = "Force Stop";
                interruptBtn.className = "tf-btn tf-btn-destructive composer-stop-btn";
            }, 2200);
        } else if (stage === "force") {
            if (forceStopTimer) clearTimeout(forceStopTimer);
            interruptBtn.dataset.stopStage = "idle";
            interruptBtn.textContent = "Interrupt";
            interruptBtn.className = "tf-btn tf-btn-warning composer-stop-btn";
        }
    });

    document.getElementById("chatSendBtn")?.addEventListener("click", () => {
        const text = composerInput.value.trim();
        if (!text) return;
        const activeTimeline =
            activeChatSession === "codex" && chatTimelineCodex ? chatTimelineCodex : chatTimeline;
        const wrap = document.createElement("div");
        wrap.className = "msg-user-wrap";
        const bubble = document.createElement("div");
        bubble.className = "msg-user";
        bubble.textContent = text;
        wrap.appendChild(bubble);
        activeTimeline.appendChild(wrap);
        composerInput.value = "";
        sessionDrafts[activeChatSession] = "";
        chatScroller.scrollTo({ top: chatScroller.scrollHeight, behavior: "smooth" });
    });

    /* ── Screen 4: New Session Sheet ───────────────────────────────────── */

    const AGENT_CONFIGS = {
        claude: {
            label: "Claude",
            models: ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"],
            permissions: ["Default (ask edits)", "Accept edits", "Plan mode"],
            accounts: ["Personal (Max)", "Work (Anthropic API)"],
        },
        codex: {
            label: "Codex",
            models: ["gpt-5.4", "gpt-5.3-codex", "gpt-5.4-mini"],
            permissions: ["On request (workspace-write)", "Untrusted", "Full auto (sandboxed)"],
            accounts: ["Personal (ChatGPT Pro)", "Team workspace"],
        },
        opencode: {
            label: "OpenCode",
            models: ["anthropic/claude-opus-4-6", "openai/gpt-5.4", "google/gemini-2.5-pro"],
            permissions: ["Workspace auto-approve", "Prompt every edit"],
            accounts: [],
        },
        kimi: {
            label: "Kimi",
            models: ["kimi-k2-thinking", "kimi-k2-0905"],
            permissions: ["Prompt every command", "Workspace auto-approve"],
            accounts: [],
        },
        antigravity: {
            label: "Antigravity",
            models: ["gemini-4-neon-high", "gemini-4-neon-medium", "gemini-3.5-pro"],
            permissions: ["Accept edits", "Ask before edits", "Plan mode"],
            accounts: [],
        },
    };

    const nsAgentCards = Array.from(document.querySelectorAll("#nsAgentGrid .agent-card"));
    const nsModel = document.getElementById("nsModel");
    const nsPermission = document.getElementById("nsPermission");
    const nsAccountWrap = document.getElementById("nsAccountWrap");
    const nsAccount = document.getElementById("nsAccount");
    const nsStartBtn = document.getElementById("nsStartBtn");
    const nsPendingBanner = document.getElementById("nsPendingBanner");
    const nsLaunchToast = document.getElementById("nsLaunchToast");
    let selectedAgent = "claude";
    let worktreePending = false;

    function fillSelect(selectEl, items) {
        selectEl.replaceChildren();
        items.forEach((label) => {
            const opt = document.createElement("option");
            opt.value = label;
            opt.textContent = label;
            selectEl.appendChild(opt);
        });
    }

    function selectAgent(agentId) {
        selectedAgent = agentId;
        const cfg = AGENT_CONFIGS[agentId];
        if (!cfg) return;
        nsAgentCards.forEach((card) =>
            card.setAttribute("aria-pressed", String(card.dataset.agent === agentId)),
        );
        fillSelect(nsModel, cfg.models);
        fillSelect(nsPermission, cfg.permissions);
        if (cfg.accounts.length > 0) {
            nsAccountWrap.classList.remove("tf-hidden");
            fillSelect(nsAccount, cfg.accounts);
        } else {
            nsAccountWrap.classList.add("tf-hidden");
        }
        nsStartBtn.textContent = worktreePending
            ? "Waiting for worktree..."
            : `Start ${cfg.label} session`;
        nsLaunchToast.classList.add("tf-hidden");
    }

    nsAgentCards.forEach((card) => {
        card.addEventListener("click", () => selectAgent(card.dataset.agent || "claude"));
    });

    document.querySelectorAll("#nsEffortPills .effort-pill").forEach((pill) => {
        pill.addEventListener("click", () => {
            document
                .querySelectorAll("#nsEffortPills .effort-pill")
                .forEach((other) => other.setAttribute("aria-pressed", String(other === pill)));
        });
    });

    const nsWtChips = Array.from(document.querySelectorAll("[data-ns-wt]"));
    nsWtChips.forEach((chip) => {
        chip.addEventListener("click", () => {
            worktreePending = chip.dataset.nsWt === "pending";
            nsWtChips.forEach((c) => c.setAttribute("aria-pressed", String(c === chip)));
            nsPendingBanner.classList.toggle("tf-hidden", !worktreePending);
            nsStartBtn.disabled = worktreePending;
            selectAgent(selectedAgent);
        });
    });

    nsStartBtn?.addEventListener("click", () => {
        if (worktreePending) return;
        const cfg = AGENT_CONFIGS[selectedAgent];
        nsLaunchToast.textContent = `Launching ${cfg.label} (${nsModel.value}) in task/mobile-companion`;
        nsLaunchToast.classList.remove("tf-hidden");
    });

    selectAgent("claude");

    /* ── Screen 5: Mobile Git Sheet ────────────────────────────────────── */

    const gitFiles = [
        {
            path: "packages/mobile/src/lib/mobile-client.ts",
            status: "M",
            group: "staged",
            add: 42,
            del: 11,
            diff: [
                "@@ -108,8 +108,16 @@ export class MobileClient {",
                "   private handleClose(event: CloseEvent) {",
                "     if (event.code === 4401) {",
                '-      this.setStatus("unauthorized");',
                "+      this.clearStoredToken();",
                '+      this.setStatus("unauthorized");',
                "       return;",
                "     }",
                "+    void this.probeAuthStatusOnAbnormalClose();",
                "   }",
                "+",
                "+  private async probeAuthStatusOnAbnormalClose() {",
                '+    const res = await fetch("/api/mobile/auth/status", {',
                "+      headers: { Authorization: `Bearer ${this.token}` },",
                "+    });",
                "+    if (res.status === 401) this.clearAndUnauth();",
                "+  }",
                " }",
            ],
        },
        {
            path: "packages/mobile/src/screens/PairScreen.tsx",
            status: "M",
            group: "staged",
            add: 28,
            del: 6,
            diff: [
                "@@ -24,6 +24,11 @@ export function PairScreen() {",
                "   useEffect(() => {",
                "     const code = extractHashCode(window.location.hash);",
                "     if (!code) return;",
                '+    window.history.replaceState(null, "", window.location.pathname);',
                "+    void exchangePairingCode(code, detectDeviceName());",
                "   }, []);",
            ],
        },
        {
            path: "packages/mobile/src/components/MobileGitSheet.tsx",
            status: "M",
            group: "unstaged",
            add: 54,
            del: 14,
            diff: [
                "@@ -86,7 +86,10 @@ export function MobileGitSheet({ repoPath }) {",
                "   async function handleCommit() {",
                "     await sendRequest(MSG.GIT_COMMIT, {",
                "       repoPath,",
                "       message: commitMessage.trim(),",
                "-      includeUnstaged: true,",
                "+      includeUnstaged: stageAll,",
                "     });",
                "   }",
            ],
        },
        {
            path: "packages/mobile/vite.config.ts",
            status: "M",
            group: "unstaged",
            add: 12,
            del: 0,
            diff: [
                "@@ -10,4 +10,9 @@ export default defineConfig({",
                '   base: "/mobile/",',
                "+  server: {",
                "+    port: 5174,",
                '+    proxy: { "/api": "http://127.0.0.1:8765" },',
                "+  },",
                " });",
            ],
        },
        {
            path: "packages/mobile/public/icon-512.png",
            status: "U",
            group: "untracked",
            add: 0,
            del: 0,
            binary: true,
            diff: [],
        },
    ];

    let activeDiffPath = gitFiles[0].path;
    let stageAll = false;
    let aheadCount = 2;

    const gitFilesTab = document.getElementById("gitFilesTab");
    const gitDiffTab = document.getElementById("gitDiffTab");
    const gitFilesPanel = document.getElementById("gitFilesPanel");
    const gitDiffPanel = document.getElementById("gitDiffPanel");
    const gitStagedList = document.getElementById("gitStagedList");
    const gitUnstagedList = document.getElementById("gitUnstagedList");
    const gitUntrackedList = document.getElementById("gitUntrackedList");
    const gitStagedCount = document.getElementById("gitStagedCount");
    const gitUnstagedCount = document.getElementById("gitUnstagedCount");
    const gitUntrackedCount = document.getElementById("gitUntrackedCount");
    const gitDiffFilePath = document.getElementById("gitDiffFilePath");
    const gitDiffStat = document.getElementById("gitDiffStat");
    const gitDiffContent = document.getElementById("gitDiffContent");
    const gitStageAllSwitch = document.getElementById("gitStageAllSwitch");
    const gitCommitBtn = document.getElementById("gitCommitBtn");
    const gitPushBtn = document.getElementById("gitPushBtn");
    const gitToast = document.getElementById("gitToast");
    const gitChips = Array.from(document.querySelectorAll("[data-git-tab]"));

    function splitPath(fullPath) {
        const idx = fullPath.lastIndexOf("/");
        if (idx === -1) return { dir: "", name: fullPath };
        return { dir: fullPath.slice(0, idx), name: fullPath.slice(idx + 1) };
    }

    function setGitTab(tab, opts = {}) {
        const showFiles = tab === "files";
        gitFilesTab.setAttribute("aria-selected", String(showFiles));
        gitDiffTab.setAttribute("aria-selected", String(!showFiles));
        gitFilesPanel.classList.toggle("tf-hidden", !showFiles);
        gitDiffPanel.classList.toggle("tf-hidden", showFiles);
        const chipMode =
            tab === "files"
                ? "files"
                : gitFiles.find((f) => f.path === activeDiffPath)?.binary || tab === "binary"
                  ? "binary"
                  : "diff";
        gitChips.forEach((c) =>
            c.setAttribute("aria-pressed", String(c.dataset.gitTab === chipMode)),
        );
        if (tab === "binary") {
            const binaryFile = gitFiles.find((f) => f.binary);
            if (binaryFile) activeDiffPath = binaryFile.path;
            renderGitDiff();
        } else if (tab === "diff") {
            if (opts.forceTextFixture && activeDiffPath.endsWith(".png")) {
                const textFile = gitFiles.find((f) => !f.binary);
                if (textFile) activeDiffPath = textFile.path;
            }
            renderGitDiff();
        }
    }

    function renderGitDiff() {
        const entry = gitFiles.find((f) => f.path === activeDiffPath) || gitFiles[0];
        if (!entry) {
            gitDiffFilePath.textContent = "Working tree clean";
            gitDiffStat.replaceChildren();
            gitDiffContent.replaceChildren();
            const msg = document.createElement("div");
            msg.style.padding = "18px 14px";
            msg.style.fontFamily = "var(--font-sans)";
            msg.style.color = "var(--muted-foreground)";
            msg.style.fontSize = "13px";
            msg.textContent = "All local changes have been committed.";
            gitDiffContent.appendChild(msg);
            return;
        }
        activeDiffPath = entry.path;
        gitDiffFilePath.textContent = entry.path;
        gitDiffStat.replaceChildren();
        if (entry.binary) {
            const tag = document.createElement("span");
            tag.style.color = "var(--muted-foreground)";
            tag.textContent = "Binary";
            gitDiffStat.appendChild(tag);

            gitDiffContent.replaceChildren();
            const msg = document.createElement("div");
            msg.style.padding = "18px 14px";
            msg.style.fontFamily = "var(--font-sans)";
            msg.style.color = "var(--muted-foreground)";
            msg.style.fontSize = "13px";
            msg.textContent =
                "Binary file diff cannot be rendered inline (icon-512.png, 38.4 KB). Stage or commit directly from the file list.";
            gitDiffContent.appendChild(msg);
            return;
        }

        const addSpan = document.createElement("span");
        addSpan.className = "diff-add";
        addSpan.textContent = `+${entry.add}`;
        const delSpan = document.createElement("span");
        delSpan.className = "diff-del";
        delSpan.textContent = `-${entry.del}`;
        gitDiffStat.append(addSpan, delSpan);

        gitDiffContent.replaceChildren();
        entry.diff.forEach((line) => {
            const div = document.createElement("div");
            let cls = "diff-line diff-line-ctx";
            if (line.startsWith("@@")) cls = "diff-line diff-line-hunk";
            else if (line.startsWith("+")) cls = "diff-line diff-line-add";
            else if (line.startsWith("-")) cls = "diff-line diff-line-del";
            div.className = cls;
            div.textContent = line;
            gitDiffContent.appendChild(div);
        });
    }

    function createGitRow(file) {
        const row = document.createElement("div");
        row.className = "git-file-row";

        const stageBtn = document.createElement("button");
        stageBtn.type = "button";
        stageBtn.className = "git-stage-btn";
        const isStaged = file.group === "staged";
        stageBtn.setAttribute("aria-label", `${isStaged ? "Unstage" : "Stage"} ${file.path}`);
        const box = document.createElement("span");
        box.className = isStaged ? "git-checkbox is-staged" : "git-checkbox";
        box.textContent = isStaged ? "✓" : "";
        stageBtn.appendChild(box);
        stageBtn.addEventListener("click", () => {
            file.group = isStaged ? (file.status === "U" ? "untracked" : "unstaged") : "staged";
            gitToast.classList.add("tf-hidden");
            renderGitLists();
        });

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "git-file-open";
        openBtn.addEventListener("click", () => {
            activeDiffPath = file.path;
            renderGitDiff();
            setGitTab(file.binary ? "binary" : "diff");
        });

        const pathWrap = document.createElement("span");
        pathWrap.className = "git-file-path";
        const { dir, name } = splitPath(file.path);
        const nameSpan = document.createElement("span");
        nameSpan.className = "git-file-name tf-truncate";
        nameSpan.textContent = name;
        const dirSpan = document.createElement("span");
        dirSpan.className = "git-file-dir tf-truncate";
        dirSpan.textContent = dir;
        pathWrap.append(nameSpan, dirSpan);

        const rightWrap = document.createElement("span");
        rightWrap.style.display = "inline-flex";
        rightWrap.style.alignItems = "center";
        rightWrap.style.gap = "8px";
        rightWrap.style.flexShrink = "0";

        if (!file.binary) {
            const stat = document.createElement("span");
            stat.className = "diff-stat";
            const a = document.createElement("span");
            a.className = "diff-add";
            a.textContent = `+${file.add}`;
            const d = document.createElement("span");
            d.className = "diff-del";
            d.textContent = `-${file.del}`;
            stat.append(a, d);
            rightWrap.appendChild(stat);
        }

        const statusLetter = document.createElement("span");
        statusLetter.className = `git-status-letter git-status-${file.status}`;
        statusLetter.textContent = file.status;
        rightWrap.appendChild(statusLetter);

        openBtn.append(pathWrap, rightWrap);
        row.append(stageBtn, openBtn);
        return row;
    }

    function renderGitLists() {
        const staged = gitFiles.filter((f) => f.group === "staged");
        const unstaged = gitFiles.filter((f) => f.group === "unstaged");
        const untracked = gitFiles.filter((f) => f.group === "untracked");

        gitStagedCount.textContent = String(staged.length);
        gitUnstagedCount.textContent = String(unstaged.length);
        gitUntrackedCount.textContent = String(untracked.length);
        gitFilesTab.textContent = `Files (${gitFiles.length})`;
        const changesBadge = document.querySelector(".changes-count");
        if (changesBadge) changesBadge.textContent = String(gitFiles.length);

        const renderBucket = (el, list, emptyLabel) => {
            el.replaceChildren();
            if (list.length === 0) {
                const empty = document.createElement("div");
                empty.style.padding = "12px 14px";
                empty.style.fontSize = "12.5px";
                empty.style.color = "var(--muted-foreground)";
                empty.textContent = emptyLabel;
                el.appendChild(empty);
                return;
            }
            list.forEach((f) => el.appendChild(createGitRow(f)));
        };

        renderBucket(gitStagedList, staged, "No staged files");
        renderBucket(gitUnstagedList, unstaged, "No unstaged changes");
        renderBucket(gitUntrackedList, untracked, "No untracked files");

        const commitCount = stageAll ? gitFiles.length : staged.length;
        gitCommitBtn.textContent = stageAll
            ? `Stage all & commit (${commitCount})`
            : `Commit staged (${commitCount})`;
        gitCommitBtn.disabled = commitCount === 0;
        gitPushBtn.textContent = aheadCount > 0 ? `Push ↑${aheadCount}` : "Up to date";
    }

    gitFilesTab?.addEventListener("click", () => setGitTab("files"));
    gitDiffTab?.addEventListener("click", () => setGitTab("diff"));
    gitChips.forEach((chip) => {
        chip.addEventListener("click", () =>
            setGitTab(chip.dataset.gitTab || "files", {
                forceTextFixture: chip.dataset.gitTab === "diff",
            }),
        );
    });

    document.getElementById("gitStageAllToggle")?.addEventListener("click", () => {
        stageAll = !stageAll;
        gitStageAllSwitch.setAttribute("aria-checked", String(stageAll));
        renderGitLists();
    });

    gitCommitBtn?.addEventListener("click", () => {
        const msg = document.getElementById("gitCommitMessage").value.trim();
        if (!msg) return;
        const toCommit = stageAll ? [...gitFiles] : gitFiles.filter((f) => f.group === "staged");
        if (toCommit.length === 0) return;
        for (let i = gitFiles.length - 1; i >= 0; i -= 1) {
            if (stageAll || gitFiles[i].group === "staged") {
                gitFiles.splice(i, 1);
            }
        }
        aheadCount += 1;
        gitToast.textContent = `Committed ${toCommit.length} file${toCommit.length === 1 ? "" : "s"} (includeUnstaged: ${stageAll})`;
        gitToast.classList.remove("tf-hidden");
        renderGitLists();
        renderGitDiff();
    });

    gitPushBtn?.addEventListener("click", () => {
        aheadCount = 0;
        gitToast.textContent = "Pushed task/mobile-companion to origin";
        gitToast.classList.remove("tf-hidden");
        renderGitLists();
    });

    renderGitLists();
    renderGitDiff();
})();

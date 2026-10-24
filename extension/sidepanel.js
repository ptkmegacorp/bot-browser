const $ = (id) => document.getElementById(id);

const state = {
	mode: "idle",
	pauseReason: null,
	connection: "unknown",
	tabAttached: false,
	chatInFlight: false,
	localActionInFlight: false,
	streamingAssistantEl: null,
	streamingMsgWrap: null,
	streamingText: "",
	currentRunId: null,
	eventAbort: null,
	statusTimer: null,
	userNearBottom: true,
	selectedModel: "",
	pendingMessage: null,
	lastDiag: "",
	agentEnabled: true,
	bindingMode: "follow_active",
	apiVersion: null,
	bindingRevision: 0,
	originPolicyMode: "approved_only",
	updatePollTimer: null,
	settingsDirty: false,
	settingsApplying: false,
	backendUrl: "http://127.0.0.1:9477",
	backendToken: "",
	turnAnchor: null,
};

const SCROLL_THRESHOLD = 48;

function escapeHtml(text) {
	return String(text)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/** Minimal safe markdown: paragraphs, **bold**, `code`, newlines. */
function isToolLeakFragment(text) {
	return /<tool_call|<function=|browser_snapshot|"tool_name"/i.test(text);
}

function renderMarkdownSafe(text) {
	const escaped = escapeHtml(text);
	const withCode = escaped.replace(/`([^`]+)`/g, "<code>$1</code>");
	const withBold = withCode.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
	const paragraphs = withBold.split(/\n{2,}/).map((p) => p.replace(/\n/g, "<br>"));
	return paragraphs.map((p) => `<p>${p}</p>`).join("");
}

function headers() {
	return {
		"Content-Type": "application/json",
		"X-Bot-Browser-Token": state.backendToken,
	};
}

function baseUrl() {
	return state.backendUrl;
}

function transcriptEl() {
	return $("transcript");
}

function isNearBottom(el) {
	return el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_THRESHOLD;
}

function updateTurnSpacer() {
	const spacer = $("turnSpacer");
	const anchor = state.turnAnchor;
	if (!anchor?.isConnected) { spacer.style.height = "0px"; return; }
	const last = spacer.previousElementSibling;
	const el = transcriptEl();
	const style = getComputedStyle(el);
	const inset = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
	const contentHeight = last.offsetTop + last.offsetHeight + parseFloat(getComputedStyle(last).marginBottom) - anchor.offsetTop;
	spacer.style.height = `${Math.max(0, el.clientHeight - contentHeight - inset)}px`;
}

function scrollTranscriptToBottom(force = false) {
	const el = transcriptEl();
	updateTurnSpacer();
	if (state.turnAnchor && !force) {
		$("scrollToBottom").hidden = isNearBottom(el);
		return;
	}
	if (force || state.userNearBottom) {
		el.scrollTop = el.scrollHeight;
		$("scrollToBottom").hidden = true;
	} else {
		$("scrollToBottom").hidden = false;
	}
}

function appendMessage(role, htmlContent, extraClass = "") {
	const wrap = document.createElement("article");
	wrap.className = `msg ${role} ${extraClass}`.trim();
	const label = document.createElement("div");
	label.className = "msg-label";
	label.textContent = role === "user" ? "You" : role === "assistant" ? "Agent" : "Notice";
	const bubble = document.createElement("div");
	bubble.className = "msg-bubble msg-content";
	if (role === "assistant" || role === "system") {
		bubble.innerHTML = htmlContent;
	} else {
		bubble.textContent = htmlContent;
	}
	wrap.append(label, bubble);
	transcriptEl().insertBefore(wrap, $("turnSpacer"));
	scrollTranscriptToBottom();
	return { wrap, bubble };
}

function addUserMessage(text) {
	const { wrap } = appendMessage("user", text);
	state.turnAnchor = wrap;
	updateTurnSpacer();
	const el = transcriptEl();
	el.scrollTop = wrap.offsetTop - parseFloat(getComputedStyle(el).paddingTop);
	$("scrollToBottom").hidden = true;
}

function setWorkingStatus(text) {
	const host = state.streamingMsgWrap;
	if (!host) return;
	let row = host.querySelector(".working-row");
	if (!row) {
		row = document.createElement("div");
		row.className = "working-row";
		row.setAttribute("role", "status");
		const dot = document.createElement("span");
		dot.className = "dot pulse";
		dot.setAttribute("aria-hidden", "true");
		const label = document.createElement("span");
		label.className = "working-text";
		row.append(dot, label);
		host.append(row);
	}
	const label = row.querySelector(".working-text");
	if (label) label.textContent = text;
	row.hidden = false;
}

function clearWorkingStatus() {
	const row = state.streamingMsgWrap?.querySelector(".working-row");
	if (row) row.remove();
}

function beginAssistantStream() {
	state.streamingText = "";
	const { wrap, bubble } = appendMessage("assistant", "");
	state.streamingAssistantEl = bubble;
	state.streamingMsgWrap = wrap;
	setWorkingStatus("Starting…");
	return bubble;
}

function updateAssistantStream(delta) {
	if (!delta || isToolLeakFragment(delta)) return;
	if (!state.streamingAssistantEl) beginAssistantStream();
	state.streamingText += delta;
	state.streamingAssistantEl.innerHTML = renderMarkdownSafe(state.streamingText);
	if (state.streamingText.trim()) clearWorkingStatus();
	scrollTranscriptToBottom();
}

function finalizeAssistantStream(finalText) {
	if (!state.streamingAssistantEl) {
		if (finalText?.trim()) {
			appendMessage("assistant", renderMarkdownSafe(finalText));
		}
		return;
	}
	if (finalText?.trim()) {
		state.streamingText = finalText;
		state.streamingAssistantEl.innerHTML = renderMarkdownSafe(finalText);
	}
	clearWorkingStatus();
	state.streamingAssistantEl = null;
	state.streamingMsgWrap = null;
	state.streamingText = "";
	state.currentRunId = null;
	scrollTranscriptToBottom();
}

function addActivityUnderAssistant(label, detail) {
	const host = state.streamingAssistantEl?.closest(".msg") ?? transcriptEl().querySelector(".msg.assistant:last-of-type");
	if (!host) return;
	const details = document.createElement("details");
	details.className = "activity";
	const summary = document.createElement("summary");
	summary.textContent = label;
	details.append(summary);
	if (detail) {
		const pre = document.createElement("div");
		pre.textContent = detail;
		details.append(pre);
	}
	host.append(details);
	scrollTranscriptToBottom();
}

function showInlineBanner(message, actionLabel, actionFn) {
	const banner = $("inlineBanner");
	banner.hidden = false;
	banner.textContent = "";
	banner.append(document.createTextNode(message));
	if (actionLabel && actionFn) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "secondary-btn";
		btn.textContent = actionLabel;
		btn.addEventListener("click", actionFn);
		banner.append(btn);
	}
}

function hideInlineBanner() {
	$("inlineBanner").hidden = true;
}

function isManuallyStopped() {
	return state.mode === "paused" && state.pauseReason === "manual";
}

function syncPausedBanner() {
	if (isManuallyStopped()) {
		hideInlineBanner();
	} else if (state.mode === "paused") {
		showInlineBanner("Agent is paused — resume to send messages.", "Resume", () => control("resume"));
	} else if (state.mode === "human_handoff") {
		showInlineBanner("Finish login in the task tab, then tap Login done.", "Login done", () =>
			control("human_handoff_done", { confirmedSafe: true }),
		);
	}
}

function setConnStatus(text, level = "") {
	const el = $("connStatus");
	el.textContent = text;
	el.className = `conn-status ${level}`.trim();
}

function updateContextBar() {
	const bar = $("contextBar");
	const showResume = state.mode === "paused" && !isManuallyStopped();
	const showHandoff = state.mode === "idle" && state.connection === "connected";
	const showDone = state.mode === "human_handoff";
	bar.hidden = !(showResume || showHandoff || showDone);
	$("resumeBtn").hidden = !showResume;
	$("handoffBtn").hidden = !showHandoff;
	$("handoffDoneBtn").hidden = !showDone;
}

function focusComposer() {
	const el = $("message");
	if (!el || el.disabled || !panelWindowFocused || document.visibilityState !== "visible" || !$("settingsPanel").hidden) return;
	el.focus();
	const end = el.value.length;
	if (typeof el.setSelectionRange === "function") {
		el.setSelectionRange(end, end);
	}
}

function focusComposerOnActivation() {
	if (!panelWindowFocused || document.visibilityState !== "visible" || !$("settingsPanel").hidden || state.connection !== "connected") return;
	if (composerFocusRequest) return composerFocusRequest;
	// Chrome's native focus target can differ from document.activeElement in a side panel.
	composerFocusRequest = (async () => {
		try {
			await fetch(`${baseUrl()}/api/extension/focus-composer`, { method: "POST", headers: headers() });
		} catch {
			// Leave manual mouse/keyboard focus usable when the backend is offline.
		} finally {
			composerFocusRequest = null;
		}
	})();
	return composerFocusRequest;
}

function blurComposer() {
	const el = $("message");
	if (document.activeElement === el) el.blur();
}

function syncAllowAllPill() {
	const input = $("allowAllSites");
	const pill = $("allowAllSitesPill");
	if (!input || !pill) return;
	pill.setAttribute("aria-checked", input.checked ? "true" : "false");
}

function updateTokenCount(usage) {
	$("tokenCount").textContent = usage
		? `${usage.input.toLocaleString()} in · ${usage.output.toLocaleString()} out`
		: "— tokens";
	$("tokenCount").title = usage
		? `Last request, including tool steps. Stop reason: ${usage.stopReason}`
		: "Token usage for the last request";
}

function resetChatUi() {
	clearWorkingStatus();
	state.turnAnchor = null;
	state.userNearBottom = true;
	transcriptEl().querySelectorAll(".msg").forEach((el) => el.remove());
	updateTurnSpacer();
	$("scrollToBottom").hidden = true;
	state.streamingAssistantEl = null;
	state.streamingMsgWrap = null;
	state.streamingText = "";
	state.currentRunId = null;
	state.pendingMessage = null;
	$("message").value = "";
	updateTokenCount(null);
	focusComposer();
}

function updateComposerForMode() {
	const running = state.mode === "running" || state.chatInFlight;
	$("stopBtn").hidden = !running;
	$("sendBtn").hidden = running;
	const blocked =
		!state.agentEnabled ||
		!state.tabAttached ||
		state.connection !== "connected" ||
		(state.mode === "paused" && !isManuallyStopped()) ||
		state.mode === "human_handoff";
	$("sendBtn").disabled = running || blocked;
	$("newChatBtn").disabled = running || state.connection !== "connected";
	const allowInput = $("allowAllSites");
	if (allowInput) {
		allowInput.disabled = state.connection !== "connected" || running;
	}
}

async function loadSettings() {
	const stored = await chrome.storage.local.get([
		"baseUrl",
		"token",
		"selectedModel",
		"agentEnabled",
		"bindingMode",
		"allowAllSites",
	]);
	state.backendUrl = (stored.baseUrl || state.backendUrl).replace(/\/$/, "");
	state.backendToken = stored.token || "";
	$("baseUrl").value = state.backendUrl;
	$("token").value = state.backendToken;
	if (stored.selectedModel) state.selectedModel = stored.selectedModel;
	if (stored.bindingMode) {
		state.bindingMode = stored.bindingMode;
		$("bindingMode").value = stored.bindingMode;
	}
	if (stored.agentEnabled === false) {
		state.agentEnabled = false;
		updateAgentSwitchUi();
	}
	if (stored.allowAllSites === true) {
		$("allowAllSites").checked = true;
		state.originPolicyMode = "all_public_web";
	}
	syncAllowAllPill();
}

async function saveSettings() {
	const payload = {
		baseUrl: baseUrl(),
		token: state.backendToken,
		selectedModel: $("model").value || state.selectedModel,
	};
	await chrome.storage.local.set({
		...payload,
		agentEnabled: state.agentEnabled,
		bindingMode: state.bindingMode,
		allowAllSites: state.originPolicyMode === "all_public_web",
	});
}

async function nextBindingRevision() {
	const stored = await chrome.storage.local.get("bindingRevision");
	const rev = (stored.bindingRevision ?? 0) + 1;
	await chrome.storage.local.set({ bindingRevision: rev });
	state.bindingRevision = rev;
	return rev;
}

function updateAgentSwitchUi() {
	const btn = $("agentEnabledSwitch");
	const on = state.agentEnabled;
	btn.setAttribute("aria-checked", on ? "true" : "false");
	btn.querySelector(".agent-switch-label").textContent = on ? "Agent on" : "Agent off";
}

async function registerAgentWindow() {
	const win = await chrome.windows.getCurrent();
	await chrome.storage.local.set({ agentWindowId: win.id });
	chrome.runtime.sendMessage({ type: "register_agent_window", windowId: win.id });
}

async function setAgentEnabled(enabled) {
	state.agentEnabled = enabled;
	updateAgentSwitchUi();
	await saveSettings();
	await control("set_agent_enabled", { enabled });
	await refreshStatus();
}

let activeTabSyncTimer = null;

function requestActiveTabSync() {
	if (activeTabSyncTimer != null) return;
	activeTabSyncTimer = setTimeout(async () => {
		activeTabSyncTimer = null;
		if (state.bindingMode !== "follow_active" || state.connection !== "connected") return;
		try {
			const win = await chrome.windows.getCurrent();
			chrome.runtime.sendMessage({ type: "sync_active_tab", windowId: win.id });
		} catch {
			/* ignore */
		}
	}, 300);
}

function disconnectEvents() {
	state.eventAbort?.abort();
	state.eventAbort = null;
}

async function connectEvents() {
	disconnectEvents();
	const url = baseUrl();
	const token = state.backendToken;
	if (!url || !token) {
		state.connection = "unpaired";
		setConnStatus("Not paired", "warn");
		showInlineBanner("Pairing required — open Settings to connect.", "Open settings", () => openSettings("connection"));
		return;
	}
	const controller = new AbortController();
	state.eventAbort = controller;
	try {
		const res = await fetch(`${url}/api/events`, { headers: headers(), signal: controller.signal });
		if (!res.ok || !res.body) {
			throw new Error("events_failed");
		}
		state.connection = "connected";
		setConnStatus(
			state.mode === "running" ? "Working" : state.mode === "paused" && !isManuallyStopped() ? "Paused" : "Connected",
			(state.mode === "paused" && !isManuallyStopped()) || state.mode === "human_handoff" ? "warn" : "ok",
		);
		if (state.mode === "paused" || state.mode === "human_handoff") syncPausedBanner();
		else hideInlineBanner();
		updateComposerForMode();
		requestActiveTabSync();
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const parts = buffer.split("\n\n");
			buffer = parts.pop() ?? "";
			for (const part of parts) {
				const line = part.split("\n").find((l) => l.startsWith("data: "));
				if (!line) continue;
				try {
					handleEvent(JSON.parse(line.slice(6)));
				} catch {
					/* ignore malformed */
				}
			}
		}
	} catch (err) {
		if (controller.signal.aborted) return;
		state.connection = "offline";
		setConnStatus("Offline", "err");
		showInlineBanner("Backend unreachable — check connection in Settings.", "Open settings", () => openSettings("connection"));
		setTimeout(() => connectEvents(), 4000);
	}
}

function handleEvent(data) {
	if (data.runId && state.currentRunId && data.runId !== state.currentRunId) return;
	switch (data.type) {
		case "run_start":
			state.currentRunId = data.runId ?? state.currentRunId;
			state.mode = "running";
			state.pauseReason = null;
			state.chatInFlight = true;
			if (!state.streamingAssistantEl) beginAssistantStream();
			setWorkingStatus("Agent is working…");
			setConnStatus("Working", "ok");
			updateComposerForMode();
			updateContextBar();
			break;
		case "text_delta":
			updateAssistantStream(data.delta ?? "");
			break;
		case "chat_reset":
			resetChatUi();
			break;
		case "run_end":
			updateTokenCount(data.usage);
			finalizeAssistantStream(data.text ?? state.streamingText);
			state.chatInFlight = false;
			state.mode = "idle";
			setConnStatus("Connected", "ok");
			updateComposerForMode();
			updateContextBar();
			refreshStatus();
			break;
		case "tool_start":
			setWorkingStatus(data.label ?? "Working…");
			addActivityUnderAssistant(data.label ?? `Activity: ${data.name}`, "");
			break;
		case "tool_end":
			setWorkingStatus("Agent is working…");
			break;
		case "provider_warning":
			appendMessage("system", renderMarkdownSafe(data.message ?? "Provider changed."), "warn");
			break;
		case "site_permission_required":
			clearWorkingStatus();
			state.chatInFlight = false;
			state.mode = "paused";
			showInlineBanner(
				data.message ?? "Site access needed — open Settings → Site permissions.",
				"Open permissions",
				() => openSettings("permissions"),
			);
			updateComposerForMode();
			refreshStatus();
			break;
		case "tab_changed":
			clearWorkingStatus();
			state.chatInFlight = false;
			state.mode = "idle";
			showInlineBanner(data.message ?? "Tab changed — send a new request to continue.");
			updateComposerForMode();
			refreshStatus();
			break;
		case "error":
			clearWorkingStatus();
			appendMessage("error", escapeHtml(data.message ?? "Error"), "error");
			state.chatInFlight = false;
			state.mode = "idle";
			state.currentRunId = null;
			updateComposerForMode();
			break;
		default:
			break;
	}
}

async function refreshStatus() {
	const url = baseUrl();
	if (!url || !state.backendToken) {
		state.connection = "unpaired";
		setConnStatus("Not paired", "warn");
		updateContextBar();
		updateComposerForMode();
		return;
	}
	try {
		const res = await fetch(`${url}/api/status`, { headers: headers() });
		if (!res.ok) {
			if (res.status === 401) {
				state.connection = "unpaired";
				setConnStatus("Auth failed", "err");
				showInlineBanner("Invalid pairing token — update in Settings.", "Open settings", () => openSettings("connection"));
			} else {
				state.connection = "offline";
				setConnStatus("Offline", "err");
			}
			updateContextBar();
			updateComposerForMode();
			return;
		}
		const data = await res.json();
		if (data.apiVersion == null || data.apiVersion < 3 || data.originPolicyMode == null) {
			showInlineBanner(
				"Backend is out of date — rebuild and restart the backend (extension reload alone is not enough).",
				"Open settings",
				() => openSettings("connection"),
			);
		}
		if (data.agentEnabled === false) state.agentEnabled = false;
		else if (data.agentEnabled === true) state.agentEnabled = true;
		if (data.bindingMode) {
			state.bindingMode = data.bindingMode;
			if (!state.settingsDirty) $("bindingMode").value = data.bindingMode;
		}
		if (typeof data.bindingRevision === "number") state.bindingRevision = data.bindingRevision;
		if (data.originPolicyMode) {
			state.originPolicyMode = data.originPolicyMode;
			$("allowAllSites").checked = data.originPolicyMode === "all_public_web";
			if (!state.settingsDirty) $("siteAccess").value = data.originPolicyMode;
		}
		state.apiVersion = data.apiVersion ?? null;
		state.pauseReason = data.pauseReason ?? null;
		updateAgentSwitchUi();
		updatePermissionUi();
		if (!state.chatInFlight) {
			state.mode = data.mode ?? "idle";
		} else if (data.mode === "idle" && state.mode !== "running") {
			state.chatInFlight = false;
			state.mode = "idle";
			clearWorkingStatus();
		}
		state.connection = "connected";
		setConnStatus(
			state.mode === "running" ? "Working" : state.mode === "paused" && !isManuallyStopped() ? "Paused" : state.mode === "human_handoff" ? "Login" : "Connected",
			(state.mode === "paused" && !isManuallyStopped()) || state.mode === "human_handoff" ? "warn" : "ok",
		);
		state.tabAttached = data.tabAttached === true;
		if (!state.tabAttached && state.bindingMode === "follow_active" && state.connection === "connected") {
			requestActiveTabSync();
		}
		populateModels(data.models ?? []);
		updateTabSummary(data.taskTab, state.tabAttached);
		renderOrigins(data.approvedOrigins ?? [], data.originPolicyMode ?? state.originPolicyMode);
		state.lastDiag = `mode ${state.mode} · tab ${state.tabAttached ? "attached" : "none"}`;
		$("connDiag").textContent = `Connected to ${url} · ${state.lastDiag}`;
		if (state.mode === "paused" || state.mode === "human_handoff") syncPausedBanner();
		else hideInlineBanner();
	} catch {
		state.connection = "offline";
		setConnStatus("Offline", "err");
		$("connDiag").textContent = "Could not reach backend.";
	}
	updateContextBar();
	updateComposerForMode();
}

function populateModels(models) {
	const select = $("model");
	if (!Array.isArray(models) || models.length === 0) return;
	const prev = state.selectedModel || select.value;
	select.innerHTML = "";
	for (const m of models) {
		const opt = document.createElement("option");
		opt.value = `${m.provider}::${m.id}`;
		opt.textContent = m.label ?? `${m.provider}/${m.id}`;
		select.appendChild(opt);
	}
	if (prev && [...select.options].some((o) => o.value === prev)) {
		select.value = prev;
	} else if (select.options.length) {
		select.value = select.options[0].value;
	}
	state.selectedModel = select.value;
}

function updateTabSummary(taskTab, attached) {
	const summary = $("tabSummary");
	const quick = $("attachTabQuick");
	if (!attached || !taskTab?.url) {
		$("tabTitle").textContent = "No tab attached";
		$("tabHost").textContent = "";
		summary.title = "";
		quick.hidden = state.connection !== "connected";
		if (!attached && state.connection === "connected") {
			const msg =
				state.bindingMode === "follow_active"
					? "Select an http(s) tab in this Agent window to bind it."
					: "Attach a tab so the agent can view or interact with the page.";
			const action = state.bindingMode === "follow_active" ? null : "Attach a tab";
			showInlineBanner(msg, action, action ? () => openSettings("browser") : undefined);
		}
		quick.hidden = state.bindingMode !== "pin_tab" || state.connection !== "connected";
		return;
	}
	try {
		const u = new URL(taskTab.url);
		$("tabHost").textContent = u.host;
		$("tabTitle").textContent = (taskTab.title || u.pathname || u.host).slice(0, 48);
		summary.title = taskTab.url;
		quick.hidden = true;
		updatePermissionCue();
		if (state.tabAttached) hideInlineBanner();
	} catch {
		$("tabTitle").textContent = "No tab attached";
		quick.hidden = false;
	}
}

function updatePermissionCue() {
	const cue = $("permCue");
	cue.hidden = state.originPolicyMode !== "all_public_web";
}

function updatePermissionUi() {
	const all = state.originPolicyMode === "all_public_web";
	$("allowAllSites").checked = all;
	syncAllowAllPill();
	$("allowAllSitesStatus").textContent = all
		? "All sites allowed — public http(s) sites in the selected tab. Local/private hosts still need explicit approval below."
		: "Only explicitly approved sites are allowed. Use the Allow all sites control next to Send.";
	updatePermissionCue();
}

function renderOrigins(origins, policyMode) {
	const mode = policyMode ?? state.originPolicyMode;
	const list = $("originList");
	list.innerHTML = "";
	if (mode === "all_public_web") {
		const li = document.createElement("li");
		li.textContent = "All public sites allowed";
		list.append(li);
	}
	if (!origins.length && mode !== "all_public_web") {
		const li = document.createElement("li");
		li.textContent = "No approved sites yet.";
		list.append(li);
		return;
	}
	for (const o of origins) {
		const li = document.createElement("li");
		li.textContent = mode === "all_public_web" ? `Local/fixture: ${o}` : o;
		list.append(li);
	}
}

async function refreshTabs() {
	const res = await fetch(`${baseUrl()}/api/tabs`, { headers: headers() });
	if (!res.ok) return;
	const data = await res.json();
	const select = $("tabList");
	select.innerHTML = "";
	for (const tab of data.tabs ?? []) {
		const opt = document.createElement("option");
		opt.value = tab.targetId;
		opt.textContent = `${tab.title || tab.url}`.slice(0, 100);
		if (tab.targetId === data.attachedTargetId) opt.selected = true;
		select.appendChild(opt);
	}
}

async function control(action, extra = {}) {
	try {
		if (action === "attach_tab" && extra.revision == null) {
			extra.revision = await nextBindingRevision();
		}
		const res = await fetch(`${baseUrl()}/api/control`, {
			method: "POST",
			headers: headers(),
			body: JSON.stringify({ action, ...extra }),
		});
		if (!res.ok) {
			const data = await res.json();
			showInlineBanner(data.message ?? data.error ?? "Could not update browser settings.");
			return false;
		}
		if (action === "pause") {
			const stopped = await res.json();
			state.mode = stopped.mode ?? state.mode;
			state.pauseReason = stopped.pauseReason ?? null;
		}
		await refreshStatus();
		return true;
	} catch {
		state.connection = "offline";
		setConnStatus("Offline", "err");
		showInlineBanner("Backend unreachable — check connection in Settings.", "Open settings", () => openSettings("connection"));
		updateContextBar();
		updateComposerForMode();
		return false;
	}
}

function renderSettingsForm() {
	$("baseUrl").value = state.backendUrl;
	$("token").value = state.backendToken;
	$("bindingMode").value = state.bindingMode;
	$("siteAccess").value = state.originPolicyMode;
	state.settingsDirty = false;
}

function readSettingsForm() {
	let url;
	try { url = new URL($("baseUrl").value.trim()); } catch { throw new Error("Enter a valid backend URL."); }
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
		throw new Error("Use an HTTP(S) backend address without a path.");
	}
	const binding = $("bindingMode").value;
	const access = $("siteAccess").value;
	if (!["follow_active", "pin_tab"].includes(binding)) throw new Error("Choose a binding mode.");
	if (!["approved_only", "all_public_web"].includes(access)) throw new Error("Choose site access.");
	return { url: url.origin, token: $("token").value.trim(), binding, access };
}

function setSettingsStatus(text, error = false) {
	$("settingsStatus").textContent = text;
	$("settingsStatus").dataset.error = String(error);
}

async function applySettingsForm() {
	if (state.settingsApplying) return;
	if (state.chatInFlight || state.mode === "running") {
		setSettingsStatus("Stop the active turn first.", true);
		return;
	}
	state.settingsApplying = true;
	for (const id of ["saveConnect", "baseUrl", "token", "bindingMode", "siteAccess"]) $(id).disabled = true;
	try {
		const form = readSettingsForm();
		const requestHeaders = { "Content-Type": "application/json", "X-Bot-Browser-Token": form.token };
		const response = await fetch(`${form.url}/api/status`, { headers: requestHeaders, signal: AbortSignal.timeout(15000) });
		if (!response.ok) throw new Error("Check backend address and token.");
		const remote = await response.json();
		if (!Number.isInteger(remote.apiVersion) || remote.apiVersion < 3 || !remote.originPolicyMode) throw new Error("Update the backend first.");
		if (form.access === "all_public_web" && remote.originPolicyMode !== "all_public_web" &&
			!confirm("Allow the agent to access all public sites, including signed-in pages?")) {
			setSettingsStatus("Cancelled.");
			return;
		}
		const changes = [
			[remote.originPolicyMode !== form.access, { action: "set_origin_policy", originPolicyMode: form.access }],
			[remote.bindingMode !== form.binding, { action: "set_binding_mode", mode: form.binding }],
		];
		for (const [changed, payload] of changes) {
			if (!changed) continue;
			const saved = await fetch(`${form.url}/api/control`, {
				method: "POST", headers: requestHeaders, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
			});
			if (!saved.ok) throw new Error("Save failed; some changes may have applied.");
		}
		state.backendUrl = form.url;
		state.backendToken = form.token;
		await refreshStatus();
		await saveSettings();
		renderSettingsForm();
		setSettingsStatus("Saved.");
		void connectEvents();
	} catch (error) {
		setSettingsStatus(error instanceof Error ? error.message : String(error), true);
	} finally {
		state.settingsApplying = false;
		for (const id of ["saveConnect", "baseUrl", "token", "bindingMode", "siteAccess"]) $(id).disabled = false;
	}
}

function openSettings(section) {
	if (!state.settingsDirty) renderSettingsForm();
	$("settingsPanel").hidden = false;
	$("settingsBackdrop").hidden = false;
	$("settingsBtn").setAttribute("aria-expanded", "true");
	if (section) {
		const el = document.querySelector(`.settings-section[data-section="${section}"]`);
		el?.scrollIntoView({ block: "start" });
	}
	if (!section || section === "updates") {
		refreshUpdateStatus(false);
	}
	void refreshTabs().catch(() => {});
	const target = { browser: "tabList", permissions: "approveOrigin", updates: "checkUpdates" }[section] ?? "baseUrl";
	$(target).focus();
}

function stopUpdatePoll() {
	if (state.updatePollTimer) {
		clearInterval(state.updatePollTimer);
		state.updatePollTimer = null;
	}
}

function startUpdatePoll() {
	stopUpdatePoll();
	state.updatePollTimer = setInterval(() => refreshUpdateStatus(false), 2000);
}

async function refreshUpdateStatus(fetchRemote = false) {
	const summary = $("updateSummary");
	const detail = $("updateDetail");
	const list = $("updateCommitList");
	const applyBtn = $("applyUpdate");
	const reloadBtn = $("reloadExtension");
	if (!summary) return;

	try {
		const res = await fetch(`${baseUrl()}/api/update/status?fetch=${fetchRemote ? 1 : 0}`, { headers: headers() });
		if (!res.ok) {
			summary.textContent = "Could not read update status (check pairing token).";
			applyBtn.disabled = true;
			return;
		}
		const data = await res.json();
		const job = data.job ?? { phase: "idle" };
		const busy = state.chatInFlight || state.mode === "running";

		if (!data.git) {
			summary.textContent = "This backend was not installed from a git clone; use git pull in your install directory.";
			detail.textContent = "";
			list.hidden = true;
			applyBtn.disabled = true;
			reloadBtn.hidden = true;
			stopUpdatePoll();
			return;
		}

		if (job.phase === "running") {
			summary.textContent = "Updating…";
			detail.textContent = job.message ?? job.step ?? "In progress";
			applyBtn.disabled = true;
			reloadBtn.hidden = true;
			list.hidden = true;
			startUpdatePoll();
			return;
		}

		stopUpdatePoll();

		if (job.phase === "succeeded") {
			summary.textContent = "Update finished.";
			detail.textContent = job.message ?? "Reload the extension to use the new side panel code.";
			reloadBtn.hidden = false;
		} else if (job.phase === "failed") {
			summary.textContent = "Last update failed.";
			detail.textContent = job.error ?? job.message ?? "See update.log on this machine.";
			reloadBtn.hidden = true;
		} else if (data.fetchError) {
			summary.textContent = `On commit ${data.headShort ?? "unknown"} (could not reach GitHub: ${data.fetchError})`;
			detail.textContent = data.dirty
				? `${data.dirtyCount} local change(s) — commit or stash before updating.`
				: "";
		} else if (data.dirty) {
			summary.textContent = `On commit ${data.headShort ?? "unknown"} with local changes.`;
			detail.textContent = "Commit or stash changes before updating from the panel.";
		} else if (data.behind > 0) {
			summary.textContent = `${data.behind} update(s) available (you are on ${data.headShort}).`;
			detail.textContent = fetchRemote ? "You can apply updates from this panel." : "Tap Check for updates to refresh from GitHub.";
		} else {
			summary.textContent = `Up to date on ${data.headShort ?? "unknown"}.`;
			detail.textContent = data.upstream ? `Tracking ${data.upstream}.` : "";
		}

		list.innerHTML = "";
		if (data.latestCommits?.length) {
			list.hidden = false;
			for (const subject of data.latestCommits) {
				const li = document.createElement("li");
				li.textContent = subject;
				list.append(li);
			}
		} else {
			list.hidden = true;
		}

		const canApply =
			!busy &&
			!data.dirty &&
			data.behind > 0 &&
			job.phase !== "running" &&
			(fetchRemote || data.behind > 0);
		applyBtn.disabled = !canApply;
		if (job.phase !== "succeeded") reloadBtn.hidden = true;
	} catch {
		summary.textContent = "Backend unreachable — cannot check for updates.";
		applyBtn.disabled = true;
	}
}

function closeSettings() {
	state.settingsDirty = false;
	$("settingsPanel").hidden = true;
	$("settingsBackdrop").hidden = true;
	$("settingsBtn").setAttribute("aria-expanded", "false");
	stopUpdatePoll();
	focusComposer();
}

$("settingsBtn").addEventListener("click", () => openSettings());
$("settingsClose").addEventListener("click", () => closeSettings());
$("settingsBackdrop").addEventListener("click", () => closeSettings());

function handleSettingsKeydown(e) {
	if ($("settingsPanel").hidden || e.isComposing) return false;
	if (e.key === "Escape") {
		e.preventDefault();
		closeSettings();
		return true;
	}
	if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey) {
		e.preventDefault();
		if (!e.repeat) void applySettingsForm();
		return true;
	}
	if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
	const controls = [...$("settingsPanel").querySelectorAll('button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled])')]
		.filter((el) => el.getClientRects().length > 0);
	const first = controls[0], last = controls[controls.length - 1];
	if (!first) return false;
	if ((e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last) || !$("settingsPanel").contains(document.activeElement)) {
		e.preventDefault();
		(e.shiftKey ? last : first).focus();
		return true;
	}
	return false;
}

document.addEventListener("keydown", (e) => {
	if (handleSettingsKeydown(e)) return;
	if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey &&
		!e.isComposing && $("settingsPanel").hidden && (state.mode === "running" || state.chatInFlight)) {
		e.preventDefault();
		if (!e.repeat) void stopAgent();
		return;
	}
	if (e.key === "Escape" && !$("settingsPanel").hidden) {
		e.preventDefault();
		closeSettings();
	}
});

transcriptEl().addEventListener("scroll", () => {
	state.userNearBottom = isNearBottom(transcriptEl());
	if (state.userNearBottom) $("scrollToBottom").hidden = true;
});

new ResizeObserver(updateTurnSpacer).observe(transcriptEl());

$("scrollToBottom").addEventListener("click", () => {
	state.turnAnchor = null;
	state.userNearBottom = true;
	scrollTranscriptToBottom(true);
});

$("model").addEventListener("change", async () => {
	state.selectedModel = $("model").value;
	await saveSettings();
});

$("settingsForm").addEventListener("submit", (e) => {
	e.preventDefault();
	void applySettingsForm();
});
for (const event of ["input", "change"]) {
	$("settingsForm").addEventListener(event, (e) => {
		if (["baseUrl", "token", "bindingMode", "siteAccess"].includes(e.target.id)) state.settingsDirty = true;
	});
}

$("attachTabQuick").addEventListener("click", async () => {
	openSettings("browser");
	await refreshTabs();
});

$("agentEnabledSwitch").addEventListener("click", async () => {
	await setAgentEnabled(!state.agentEnabled);
});

$("allowAllSitesPill").setAttribute("role", "switch");
$("allowAllSites").addEventListener("change", async (e) => {
	const wantAll = e.target.checked;
	if (wantAll) {
		const ok = confirm(
			"The agent may read and interact with any website in the selected tab, including signed-in pages. Only enable this if you trust the task.",
		);
		if (!ok) {
			e.target.checked = false;
			syncAllowAllPill();
			return;
		}
	}
	const mode = wantAll ? "all_public_web" : "approved_only";
	state.originPolicyMode = mode;
	syncAllowAllPill();
	await saveSettings();
	await control("set_origin_policy", { originPolicyMode: mode });
	if (wantAll && state.mode === "paused") {
		await control("resume");
	}
	updatePermissionUi();
	await refreshStatus();
});

async function startNewChat() {
	if (state.localActionInFlight || state.chatInFlight || state.mode === "running") {
		showInlineBanner("Stop the current request before starting a new chat.");
		return false;
	}
	if (state.connection !== "connected") {
		showInlineBanner("Connect to the backend before starting a new chat.");
		return false;
	}
	state.localActionInFlight = true;
	state.chatInFlight = true;
	updateComposerForMode();
	try {
		const res = await fetch(`${baseUrl()}/api/new-chat`, { method: "POST", headers: headers() });
		if (!res.ok) throw new Error("reset_failed");
		resetChatUi();
		return true;
	} catch {
		showInlineBanner("Could not start a new chat. Wait for the current request to finish and try again.");
		return false;
	} finally {
		state.localActionInFlight = false;
		state.chatInFlight = false;
		updateComposerForMode();
	}
}

async function stopAgent() {
	if (state.localActionInFlight) return false;
	if (state.connection !== "connected") {
		showInlineBanner("Connect to the backend to stop the agent.");
		return false;
	}
	state.localActionInFlight = true;
	try {
		if (!await control("pause")) return false;
		clearWorkingStatus();
		syncPausedBanner();
		updateComposerForMode();
		return true;
	} finally {
		state.localActionInFlight = false;
	}
}

async function runComposerCommand(message) {
	const match = /^\/(new|stop|settings)(?:\s+(.*))?$/s.exec(message);
	if (!match) return false;
	if (match[2]?.trim()) {
		showInlineBanner(`Usage: /${match[1]} (no arguments)`);
		return true;
	}
	if (match[1] === "settings") {
		if ($("message").value.trim() === message) $("message").value = "";
		openSettings();
		return true;
	}
	const ok = match[1] === "new" ? await startNewChat() : await stopAgent();
	if (ok && $("message").value.trim() === message) $("message").value = "";
	focusComposer();
	return true;
}

$("composer").addEventListener("submit", async (e) => {
	e.preventDefault();
	if (await runComposerCommand($("message").value.trim())) return;
	if (state.localActionInFlight || state.chatInFlight || state.connection !== "connected") return;
	if (!state.agentEnabled) {
		showInlineBanner("Agent is disabled. Turn the agent on to send requests.");
		return;
	}
	if (!state.tabAttached) {
		const message = $("message").value.trim();
		if (message) state.pendingMessage = message;
		if (state.bindingMode === "follow_active") {
			const win = await chrome.windows.getCurrent();
			chrome.runtime.sendMessage({ type: "sync_active_tab", windowId: win.id });
			showInlineBanner("Select an http(s) tab in this Agent window, then send again.");
		} else {
			showInlineBanner(
				"Attach a tab so the agent can view or interact with the page.",
				"Attach a tab",
				() => openSettings("browser"),
			);
		}
		return;
	}
	const message = $("message").value.trim();
	if (!message) return;
	const draft = message;
	state.pendingMessage = null;
	$("message").value = "";
	state.chatInFlight = true;
	state.currentRunId = null;
	updateComposerForMode();
	focusComposer();
	addUserMessage(draft);
	beginAssistantStream();
	setWorkingStatus("Starting…");
	const body = { message: draft };
	const modelVal = $("model").value;
	if (modelVal) {
		const [provider, id] = modelVal.split("::");
		body.model = { provider, id };
	}
	try {
		const res = await fetch(`${baseUrl()}/api/chat`, {
			method: "POST",
			headers: headers(),
			body: JSON.stringify(body),
		});
		const data = await res.json();
		if (!res.ok) {
			$("message").value = draft;
			clearWorkingStatus();
			if (!state.streamingText.trim()) {
				state.streamingMsgWrap?.remove();
				state.streamingAssistantEl = null;
				state.streamingMsgWrap = null;
			}
			// Status polling may clear a banner; keep the rejection in the transcript.
			appendMessage("error", String(data.message ?? data.error ?? "Request failed."), "error");
			const err = data.error ?? "request_failed";
			if (err === "agent_paused") {
				showInlineBanner("Agent is paused — resume or finish login first.", "Resume", () => control("resume"));
			} else if (err === "agent_disabled") {
				state.agentEnabled = false;
				updateAgentSwitchUi();
				showInlineBanner(data.message ?? "Agent is disabled.");
			} else if (err === "origin_not_approved") {
				showInlineBanner(
					data.message ?? "Site access needed — open Settings → Site permissions.",
					"Open permissions",
					() => openSettings("permissions"),
				);
			} else if (err === "no_tab_attached") {
				state.pendingMessage = draft;
				state.tabAttached = false;
				updateTabSummary(null, false);
				showInlineBanner(data.message ?? "Attach a tab so the agent can view or interact with the page.", "Attach a tab", () =>
					openSettings("browser"),
				);
			} else {
				if (data.message) state.lastDiag = data.message;
			}
		} else {
			updateTokenCount(data.usage);
			if (data.runId) state.currentRunId = data.runId;
			if (data.text && state.streamingAssistantEl) {
				finalizeAssistantStream(data.text);
			}
		}
	} catch {
		$("message").value = draft;
		clearWorkingStatus();
		appendMessage("error", "Network error — open Settings to reconnect.", "error");
		showInlineBanner("Network error — open Settings to reconnect.", "Open settings", () => openSettings("connection"));
	} finally {
		state.chatInFlight = false;
		await refreshStatus();
		updateComposerForMode();
		focusComposer();
	}
});

$("newChatBtn").addEventListener("click", () => { void startNewChat(); });

$("message").addEventListener("keydown", (e) => {
	if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
		e.preventDefault();
		$("composer").requestSubmit();
	}
});

$("stopBtn").addEventListener("click", () => { void stopAgent(); });
$("resumeBtn").addEventListener("click", () => control("resume"));
$("handoffBtn").addEventListener("click", () => control("human_handoff"));
$("handoffDoneBtn").addEventListener("click", () => control("human_handoff_done", { confirmedSafe: true }));

$("approveOriginBtn").addEventListener("click", async () => {
	const origin = $("approveOrigin").value.trim();
	if (!origin) return;
	await control("approve_origin", { origin });
	$("approveOrigin").value = "";
	await refreshStatus();
});

$("checkUpdates")?.addEventListener("click", () => refreshUpdateStatus(true));
$("applyUpdate")?.addEventListener("click", async () => {
	const applyBtn = $("applyUpdate");
	applyBtn.disabled = true;
	try {
		const res = await fetch(`${baseUrl()}/api/update/apply`, { method: "POST", headers: headers(), body: "{}" });
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			showInlineBanner(data.message ?? data.error ?? "Update could not start.");
			await refreshUpdateStatus(false);
			return;
		}
		showInlineBanner("Update started. The backend will restart when finished.");
		startUpdatePoll();
		await refreshUpdateStatus(false);
	} catch {
		showInlineBanner("Backend unreachable while starting update.");
	}
});
$("reloadExtension")?.addEventListener("click", () => {
	chrome.runtime.reload();
});

$("refreshTabs").addEventListener("click", () => refreshTabs());
$("detachTab").addEventListener("click", () => control("detach_tab"));
$("attachTab").addEventListener("click", async () => {
	const targetId = $("tabList").value;
	if (!targetId) return;
	await control("attach_tab", { targetId });
	await refreshTabs();
	await refreshStatus();
	if (state.pendingMessage && state.tabAttached) {
		$("message").value = state.pendingMessage;
		state.pendingMessage = null;
	}
});

// Exposed for panel E2E helpers.
globalThis.refreshStatus = refreshStatus;
globalThis.control = control;
globalThis.openSettings = openSettings;
globalThis.closeSettings = closeSettings;

let panelWindowId = null;
let panelWindowFocused = false;
let composerFocusRequest = null;
let windowFocusObservation = 0;
async function syncNativeWindowFocus(forceActivation = false) {
	const observation = ++windowFocusObservation;
	try {
		const win = await chrome.windows.getCurrent();
		if (observation !== windowFocusObservation) return;
		const wasFocused = panelWindowFocused;
		panelWindowId = win.id;
		panelWindowFocused = win.focused;
		if (!panelWindowFocused) blurComposer();
		else if (!wasFocused || forceActivation === true) return focusComposerOnActivation();
	} catch { /* Closing/reloading a panel invalidates its Chrome context. */ }
}
void syncNativeWindowFocus();
chrome.windows.onFocusChanged.addListener(() => syncNativeWindowFocus(true));
// Some Linux WMs omit Chrome's focus-loss event when another application activates.
// Sample only the local native window flag; DOM hasFocus() can remain true in a side panel.
setInterval(syncNativeWindowFocus, 250);
// DOM focus events also fire during scripted element.focus(); avoid a refocusing loop.
window.addEventListener("blur", blurComposer);

document.addEventListener("visibilitychange", () => {
	if (document.visibilityState !== "visible") { blurComposer(); return; }
	void syncNativeWindowFocus();
	focusComposerOnActivation();
	refreshStatus();
	requestActiveTabSync();
	connectEvents();
});

loadSettings().then(async () => {
	updateAgentSwitchUi();
	updatePermissionUi();
	await registerAgentWindow();
	if (state.originPolicyMode === "all_public_web") {
		await control("set_origin_policy", { originPolicyMode: "all_public_web" });
	}
	await refreshStatus();
	state.statusTimer = setInterval(refreshStatus, 3000);
	await connectEvents();
	focusComposerOnActivation();
}).catch(() => {
	state.connection = "offline";
	setConnStatus("Offline", "err");
	showInlineBanner("Could not initialize the panel. Reload it to reconnect.");
	updateComposerForMode();
});

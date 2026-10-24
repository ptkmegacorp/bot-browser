import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../extension/sidepanel.js", import.meta.url), "utf8");
const focusCode = source.slice(source.indexOf("function focusComposer()"), source.indexOf("function syncAllowAllPill()"));
const actionsCode = source.slice(source.indexOf("async function startNewChat()"), source.indexOf('$("composer").addEventListener("submit"'));
const keyCode = source.slice(source.indexOf('function handleSettingsKeydown('), source.indexOf('transcriptEl().addEventListener("scroll"'));
const submitCode = source.slice(source.indexOf('$("composer").addEventListener("submit"'), source.indexOf('$("newChatBtn").addEventListener("click"'));
const enterCode = source.slice(source.indexOf('$("message").addEventListener("keydown"'), source.indexOf('$("stopBtn").addEventListener("click"'));
const activationCode = source.slice(source.indexOf("let panelWindowId = null;"), source.indexOf("loadSettings().then(async () =>"));

function setup() {
	const events: Record<string, Function> = {};
	const elements: Record<string, any> = {
		message: { value: "", disabled: false, focus: vi.fn(), blur: vi.fn(), setSelectionRange: vi.fn(), addEventListener: (key: string, fn: Function) => { events[`message:${key}`] = fn; } },
		settingsPanel: { hidden: true, querySelectorAll: () => [], contains: () => true },
		composer: { requestSubmit: vi.fn(), addEventListener: (key: string, fn: Function) => { events[`composer:${key}`] = fn; } },
	};
	const state = { mode: "idle", pauseReason: null as string | null, connection: "connected", chatInFlight: false, localActionInFlight: false, agentEnabled: false, tabAttached: false };
	const nativeWindow = { id: 7, focused: false };
	const ctx = {
		nativeWindow, setInterval: vi.fn(),
		$: (id: string) => elements[id], state,
		document: { activeElement: null as any, visibilityState: "visible", addEventListener: (key: string, fn: Function) => { events[`document:${key}`] = fn; } },
		window: { addEventListener: (key: string, fn: Function) => { events[`window:${key}`] = fn; } },
		chrome: { windows: { getCurrent: async () => ({ ...nativeWindow }), onFocusChanged: { addListener: (fn: Function) => { events.chromeFocus = fn; } } } },
		fetch: vi.fn(async () => ({ ok: true })), baseUrl: () => "http://127.0.0.1:9477", headers: () => ({ "X-Bot-Browser-Token": "test" }),
		control: vi.fn(async (action: string) => {
			if (action === "pause") { state.mode = "paused"; state.pauseReason = "manual"; }
			return true;
		}), resetChatUi: vi.fn(() => { elements.message.value = ""; }),
		showInlineBanner: vi.fn(), updateComposerForMode: vi.fn(), clearWorkingStatus: vi.fn(), syncPausedBanner: vi.fn(),
		openSettings: vi.fn(() => { elements.settingsPanel.hidden = false; }), applySettingsForm: vi.fn(),
		closeSettings: vi.fn(), refreshStatus: vi.fn(), requestActiveTabSync: vi.fn(), connectEvents: vi.fn(),
	};
	const api = runInNewContext(`${focusCode}\n${actionsCode}\n${keyCode}\n${submitCode}\n${enterCode}\n${activationCode}\n({ startNewChat, stopAgent, runComposerCommand, focusComposerOnActivation, syncNativeWindowFocus })`, ctx);
	return { ctx, state, elements, events, api };
}
function key(overrides = {}) {
	return { key: "Tab", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, isComposing: false, preventDefault: vi.fn(), ...overrides };
}

describe("composer local commands", () => {
	it("/new resets through the authenticated endpoint even with agent disabled and no tab", async () => {
		const { api, ctx, elements } = setup();
		elements.message.value = "/new";
		expect(await api.runComposerCommand("/new")).toBe(true);
		expect(ctx.fetch).toHaveBeenCalledWith("http://127.0.0.1:9477/api/new-chat", { method: "POST", headers: { "X-Bot-Browser-Token": "test" } });
		expect(ctx.resetChatUi).toHaveBeenCalledOnce();
		expect(elements.message.value).toBe("");
	});
	it("/stop during an in-flight chat uses pause and keeps the request lock until it settles", async () => {
		const { api, ctx, state, elements } = setup();
		state.chatInFlight = true;
		state.mode = "running";
		elements.message.value = "/stop";
		await api.runComposerCommand("/stop");
		expect(ctx.control).toHaveBeenCalledWith("pause");
		expect(state.mode).toBe("paused");
		expect(state.chatInFlight).toBe(true);
		expect(elements.message.value).toBe("");
		expect(ctx.fetch).not.toHaveBeenCalled();
	});
	it.each(["/new", "/stop"])("submit dispatches %s locally before ordinary chat guards", async (command) => {
		const { events, ctx, elements } = setup();
		elements.message.value = command;
		await events["composer:submit"]({ preventDefault() {} });
		expect(ctx.fetch.mock.calls.every(([url]) => !String(url).endsWith("/api/chat"))).toBe(true);
		expect(command === "/new" ? ctx.resetChatUi : ctx.control).toHaveBeenCalledOnce();
	});
	it("/settings opens locally while disconnected or running and leaves focus in settings", async () => {
		const { api, ctx, state, elements } = setup();
		state.connection = "offline";
		state.chatInFlight = true;
		elements.message.value = "/settings";
		expect(await api.runComposerCommand("/settings")).toBe(true);
		expect(ctx.openSettings).toHaveBeenCalledOnce();
		expect(elements.message.value).toBe("");
		expect(elements.message.focus).not.toHaveBeenCalled();
		expect(ctx.fetch).not.toHaveBeenCalled();
	});
	it("blocks /new during a request and preserves the command", async () => {
		const { api, ctx, state, elements } = setup();
		state.chatInFlight = true;
		elements.message.value = "/new";
		await api.runComposerCommand("/new");
		expect(ctx.fetch).not.toHaveBeenCalled();
		expect(elements.message.value).toBe("/new");
	});
	it.each(["/new", "/stop"])("preserves %s while disconnected", async (command) => {
		const { api, ctx, state, elements } = setup();
		state.connection = "offline";
		elements.message.value = command;
		await api.runComposerCommand(command);
		expect(ctx.fetch).not.toHaveBeenCalled();
		expect(ctx.control).not.toHaveBeenCalled();
		expect(elements.message.value).toBe(command);
	});
	it("failed reset keeps the transcript and command", async () => {
		const { api, ctx, elements, state } = setup();
		ctx.fetch.mockResolvedValueOnce({ ok: false });
		elements.message.value = "/new";
		await api.runComposerCommand("/new");
		expect(ctx.resetChatUi).not.toHaveBeenCalled();
		expect(elements.message.value).toBe("/new");
		expect(state.localActionInFlight).toBe(false);
	});
	it("failed stop preserves running state and draft", async () => {
		const { api, ctx, elements, state } = setup();
		ctx.control.mockResolvedValueOnce(false);
		state.mode = "running";
		elements.message.value = "/stop";
		await api.runComposerCommand("/stop");
		expect(state.mode).toBe("running");
		expect(elements.message.value).toBe("/stop");
	});
	it("deduplicates rapid stop requests and leaves non-command drafts intact", async () => {
		const { api, ctx, elements } = setup();
		let release!: (value: boolean) => void;
		ctx.control.mockImplementationOnce(() => new Promise<boolean>((resolve) => { release = resolve; }));
		elements.message.value = "draft stays";
		const first = api.stopAgent();
		await api.stopAgent();
		expect(ctx.control).toHaveBeenCalledOnce();
		release(true);
		await first;
		expect(elements.message.value).toBe("draft stays");
	});
	it("validates command arguments and passes ordinary messages through", async () => {
		const { api, ctx } = setup();
		expect(await api.runComposerCommand("/new extra")).toBe(true);
		expect(ctx.showInlineBanner).toHaveBeenCalledWith("Usage: /new (no arguments)");
		for (const text of ["hello", "/newspaper", "please /stop", "/tmp/file"]) expect(await api.runComposerCommand(text)).toBe(false);
		expect(ctx.fetch).not.toHaveBeenCalled();
	});
});

describe("Tab and Enter", () => {
	it("plain Tab stops a running agent without clearing the draft", () => {
		const { events, state, ctx, elements } = setup();
		state.mode = "running";
		elements.message.value = "next request";
		const e = key();
		events["document:keydown"](e);
		expect(e.preventDefault).toHaveBeenCalledOnce();
		expect(ctx.control).toHaveBeenCalledWith("pause");
		expect(elements.message.value).toBe("next request");
	});
	it.each([{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }])("preserves modified/IME Tab %j", (mods) => {
		const { events, state, ctx } = setup();
		state.mode = "running";
		const e = key(mods);
		events["document:keydown"](e);
		expect(e.preventDefault).not.toHaveBeenCalled();
		expect(ctx.control).not.toHaveBeenCalled();
	});
	it("preserves Tab navigation while idle and inside settings", () => {
		const { events, state, ctx, elements } = setup();
		const idle = key();
		events["document:keydown"](idle);
		state.mode = "running";
		elements.settingsPanel.hidden = false;
		const settings = key();
		events["document:keydown"](settings);
		expect(idle.preventDefault).not.toHaveBeenCalled();
		expect(settings.preventDefault).not.toHaveBeenCalled();
		expect(ctx.control).not.toHaveBeenCalled();
	});
	it("key repeat does not fire another stop", () => {
		const { events, state, ctx } = setup();
		state.mode = "running";
		events["document:keydown"](key({ repeat: true }));
		expect(ctx.control).not.toHaveBeenCalled();
	});
	it("Enter submits; Shift+Enter and IME confirmation remain untouched", () => {
		const { events, elements } = setup();
		for (const mods of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) events["message:keydown"](key({ key: "Enter", ...mods }));
		expect(elements.composer.requestSubmit).not.toHaveBeenCalled();
		events["message:keydown"](key({ key: "Enter" }));
		expect(elements.composer.requestSubmit).toHaveBeenCalledOnce();
	});
});

describe("activation focus", () => {
	it("requests authenticated native activation instead of painting DOM focus", async () => {
		const { events, ctx, elements, api } = setup();
		await Promise.resolve();
		ctx.nativeWindow.focused = true;
		await events.chromeFocus(7);
		await api.focusComposerOnActivation();
		expect(ctx.fetch).toHaveBeenCalledWith("http://127.0.0.1:9477/api/extension/focus-composer", { method: "POST", headers: { "X-Bot-Browser-Token": "test" } });
		expect(elements.message.focus).not.toHaveBeenCalled();
		expect(events["window:focus"]).toBeUndefined();
	});
	it("ignores other windows, hidden panels, offline connections and settings", async () => {
		const { events, ctx, elements, state } = setup();
		await Promise.resolve();
		events.chromeFocus(8);
		ctx.document.visibilityState = "hidden";
		events.chromeFocus(7);
		ctx.document.visibilityState = "visible";
		elements.settingsPanel.hidden = false;
		events.chromeFocus(7);
		elements.settingsPanel.hidden = true;
		state.connection = "offline";
		events.chromeFocus(7);
		expect(ctx.fetch).not.toHaveBeenCalled();
		expect(elements.message.focus).not.toHaveBeenCalled();
	});
	it("clears the caret on native window deactivation and panel blur", async () => {
		const { events, ctx, elements } = setup();
		await Promise.resolve();
		ctx.document.activeElement = elements.message;
		await events.chromeFocus(-1);
		events["window:blur"]();
		expect(elements.message.blur).toHaveBeenCalledTimes(2);
	});
	it("samples the native flag when the WM omits the focus-loss event", async () => {
		const { events, ctx, elements, api } = setup();
		await Promise.resolve();
		ctx.nativeWindow.focused = true;
		await events.chromeFocus(7);
		ctx.document.activeElement = elements.message;
		ctx.nativeWindow.focused = false;
		await api.syncNativeWindowFocus();
		expect(elements.message.blur).toHaveBeenCalledOnce();
		expect(ctx.setInterval).toHaveBeenCalledWith(expect.any(Function), 250);
	});
	it("coalesces duplicate activation requests", async () => {
		const { events, ctx, api } = setup();
		await Promise.resolve();
		let release!: () => void;
		ctx.fetch.mockImplementationOnce(() => new Promise<any>((resolve) => { release = () => resolve({ ok: true }); }));
		ctx.nativeWindow.focused = true;
		const pending = events.chromeFocus(7);
		await vi.waitFor(() => expect(ctx.fetch).toHaveBeenCalledOnce());
		api.focusComposerOnActivation();
		expect(ctx.fetch).toHaveBeenCalledOnce();
		release(); await pending;
	});
});

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
const source = readFileSync(new URL("../extension/sidepanel.js", import.meta.url), "utf8");
const banners = source.slice(source.indexOf("function isManuallyStopped()"), source.indexOf("function setConnStatus("));
const contextBar = source.slice(source.indexOf("function updateContextBar()"), source.indexOf("function focusComposer()"));
const composer = source.slice(source.indexOf("function updateComposerForMode()"), source.indexOf("async function loadSettings()"));

function setup(reason: string | null, mode = "paused") {
	const state = { mode, pauseReason: reason, agentEnabled: true, tabAttached: true, connection: "connected", chatInFlight: false };
	const elements = Object.fromEntries(["stopBtn", "sendBtn", "newChatBtn", "allowAllSites", "contextBar", "resumeBtn", "handoffBtn", "handoffDoneBtn"].map(id => [id, { hidden: false, disabled: false }]));
	const hideInlineBanner = vi.fn(), showInlineBanner = vi.fn();
	const api = runInNewContext(`${banners}\n${contextBar}\n${composer}\n({syncPausedBanner,updateComposerForMode,updateContextBar})`, {
		state, $: (id: string) => elements[id], hideInlineBanner, showInlineBanner, control: vi.fn(),
	});
	return { state, elements, api, hideInlineBanner, showInlineBanner };
}

describe("manual Stop is ready for the next turn", () => {
	it("enables Send and hides the pause notice/Resume after Stop", () => {
		const { api, elements, hideInlineBanner, showInlineBanner } = setup("manual");
		api.updateComposerForMode(); api.updateContextBar(); api.syncPausedBanner();
		expect(elements.sendBtn.disabled).toBe(false);
		expect(elements.resumeBtn.hidden).toBe(true);
		expect(hideInlineBanner).toHaveBeenCalledOnce();
		expect(showInlineBanner).not.toHaveBeenCalled();
	});
	it.each(["permission", null])("preserves blocking pauses with reason %s", (reason) => {
		const { api, elements, showInlineBanner } = setup(reason);
		api.updateComposerForMode(); api.updateContextBar(); api.syncPausedBanner();
		expect(elements.sendBtn.disabled).toBe(true);
		expect(elements.resumeBtn.hidden).toBe(false);
		expect(showInlineBanner).toHaveBeenCalledOnce();
	});
	it("keeps human-login handoff blocked", () => {
		const { api, elements, showInlineBanner } = setup(null, "human_handoff");
		api.updateComposerForMode(); api.syncPausedBanner();
		expect(elements.sendBtn.disabled).toBe(true);
		expect(showInlineBanner).toHaveBeenCalledWith(expect.stringContaining("Finish login"), expect.any(String), expect.any(Function));
	});
	it("still waits for the cancelled HTTP request to settle", () => {
		const { api, elements, state } = setup("manual");
		state.chatInFlight = true;
		api.updateComposerForMode();
		expect(elements.sendBtn.disabled).toBe(true);
	});
});

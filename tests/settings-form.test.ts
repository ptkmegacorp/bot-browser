import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
const source = readFileSync(new URL("../extension/sidepanel.js", import.meta.url), "utf8");
const connection = source.slice(source.indexOf("function headers()"), source.indexOf("function transcriptEl()"));
const functions = source.slice(source.indexOf("function renderSettingsForm()"), source.indexOf("function stopUpdatePoll()"));
const keys = source.slice(source.indexOf("function handleSettingsKeydown("), source.indexOf('document.addEventListener("keydown"'));

function setup() {
	const elements: Record<string, any> = {};
	for (const id of ["baseUrl", "token", "bindingMode", "siteAccess", "settingsStatus", "settingsPanel", "settingsBackdrop", "settingsBtn", "settingsClose", "saveConnect", "tabList", "approveOrigin", "checkUpdates"]) {
		elements[id] = { value: "", disabled: false, hidden: false, dataset: {}, focus: vi.fn(), setAttribute: vi.fn(), getClientRects: () => [{}] };
	}
	const state = {
		mode: "idle", chatInFlight: false, settingsApplying: false, settingsDirty: true,
		backendUrl: "http://127.0.0.1:9477", backendToken: "paired-token", bindingMode: "follow_active", originPolicyMode: "approved_only",
	};
	Object.assign(elements.baseUrl, { value: state.backendUrl }); elements.token.value = state.backendToken;
	elements.bindingMode.value = state.bindingMode; elements.siteAccess.value = state.originPolicyMode;
	const remote = { apiVersion: 3, bindingMode: "follow_active", originPolicyMode: "approved_only" };
	const focusOrder = [elements.settingsClose, elements.baseUrl, elements.token, elements.bindingMode, elements.siteAccess, elements.saveConnect];
	const ctx = {
		state, URL, AbortSignal, $: (id: string) => elements[id],
		document: { activeElement: elements.baseUrl, querySelector: () => ({ scrollIntoView() {} }) },
		fetch: vi.fn(async (_url: string, options: any) => {
			if (options?.method === "POST") {
				const body = JSON.parse(options.body);
				if (body.action === "set_origin_policy") remote.originPolicyMode = body.originPolicyMode;
				if (body.action === "set_binding_mode") remote.bindingMode = body.mode;
			}
			return { ok: true, json: async () => ({ ...remote }) };
		}),
		confirm: vi.fn(() => true), saveSettings: vi.fn(), connectEvents: vi.fn(), closeSettings: vi.fn(), refreshTabs: vi.fn(async () => {}), refreshUpdateStatus: vi.fn(),
		refreshStatus: vi.fn(async () => { state.bindingMode = remote.bindingMode; state.originPolicyMode = remote.originPolicyMode; }),
	};
	elements.settingsPanel.querySelectorAll = () => focusOrder;
	elements.settingsPanel.contains = (el: unknown) => focusOrder.includes(el);
	const api = runInNewContext(`${connection}\n${functions}\n${keys}\n({readSettingsForm,renderSettingsForm,applySettingsForm,openSettings,handleSettingsKeydown,headers,baseUrl})`, ctx);
	return { api, ctx, state, elements, remote, focusOrder };
}
function event(key: string, extra = {}) { return { key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, repeat: false, preventDefault: vi.fn(), ...extra }; }

describe("compact settings form", () => {
	it("uses editable single-line fields and a collapsed native tab selector", () => {
		const html = readFileSync(new URL("../extension/sidepanel.html", import.meta.url), "utf8");
		const settings = html.slice(html.indexOf('<aside id="settingsPanel"'));
		expect(settings).toContain('id="baseUrl" type="url"');
		expect(settings).toContain('id="token" type="password"');
		expect(settings).not.toMatch(/<textarea|configEditor|<details|size="4"|data-section="help"/);
		expect(settings).toContain('<select id="tabList" aria-label="Chrome tab">');
	});
	it("loads saved settings into ordinary fields", () => {
		const { api, state, elements } = setup(); api.renderSettingsForm();
		expect(elements.baseUrl.value).toBe(state.backendUrl); expect(elements.token.value).toBe(state.backendToken);
		expect(elements.bindingMode.value).toBe("follow_active"); expect(elements.siteAccess.value).toBe("approved_only");
	});
	it("editing connection fields leaves background requests on the active connection", () => {
		const { api, state, elements } = setup(); elements.baseUrl.value = "http://localhost:1234"; elements.token.value = "unsaved";
		expect(api.baseUrl()).toBe(state.backendUrl); expect(api.headers()["X-Bot-Browser-Token"]).toBe(state.backendToken);
	});
	it.each(["not a url", "file:///tmp/settings", "http://user:secret@localhost", "http://localhost/path", "http://localhost?token=x"])("rejects invalid backend %s", (url) => {
		const { api, elements } = setup(); elements.baseUrl.value = url; expect(() => api.readSettingsForm()).toThrow();
	});
	it("validates native selector choices", () => {
		const { api, elements } = setup(); elements.bindingMode.value = "unexpected"; expect(() => api.readSettingsForm()).toThrow();
		elements.bindingMode.value = "pin_tab"; elements.siteAccess.value = "unexpected"; expect(() => api.readSettingsForm()).toThrow();
	});
	it("authenticates first, saves changed fields and keeps settings open", async () => {
		const { api, ctx, elements, state } = setup(); elements.bindingMode.value = "pin_tab";
		await api.applySettingsForm();
		const posts = ctx.fetch.mock.calls.filter(([, options]) => options.method === "POST");
		expect(posts).toHaveLength(1); expect(JSON.parse(posts[0][1].body)).toEqual({ action: "set_binding_mode", mode: "pin_tab" });
		expect(ctx.saveSettings).toHaveBeenCalledOnce(); expect(ctx.closeSettings).not.toHaveBeenCalled();
		expect(state.settingsDirty).toBe(false); expect(elements.settingsStatus.textContent).toBe("Saved."); expect(elements.token.disabled).toBe(false);
	});
	it("rejected authentication preserves the active connection and edits", async () => {
		const { api, ctx, elements, state } = setup(); ctx.fetch.mockResolvedValueOnce({ ok: false, json: async () => ({}) } as never);
		elements.baseUrl.value = "http://localhost:1234"; elements.token.value = "candidate";
		await api.applySettingsForm();
		expect(ctx.saveSettings).not.toHaveBeenCalled(); expect(state.backendToken).toBe("paired-token");
		expect(state.backendUrl).toBe("http://127.0.0.1:9477"); expect(elements.token.value).toBe("candidate");
		expect(elements.settingsStatus.dataset.error).toBe("true");
	});
	it("keeps unsaved fields intact if a background status refresh occurs", () => {
		const refresh = source.slice(source.indexOf("async function refreshStatus()"), source.indexOf("function populateModels("));
		expect(refresh).toContain('if (!state.settingsDirty) $("bindingMode").value = data.bindingMode');
		expect(refresh).toContain('if (!state.settingsDirty) $("siteAccess").value = data.originPolicyMode');
	});
	it("requires confirmation before broadening website access", async () => {
		const { api, ctx, elements } = setup(); ctx.confirm.mockReturnValue(false); elements.siteAccess.value = "all_public_web";
		await api.applySettingsForm(); expect(ctx.confirm).toHaveBeenCalledOnce(); expect(ctx.fetch).toHaveBeenCalledOnce(); expect(ctx.saveSettings).not.toHaveBeenCalled();
	});
	it("preserves credentials on partial server failure", async () => {
		const { api, ctx, elements, state } = setup();
		ctx.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ apiVersion: 3, bindingMode: "follow_active", originPolicyMode: "approved_only" }) });
		ctx.fetch.mockResolvedValueOnce({ ok: false, json: async () => ({}) } as never);
		elements.baseUrl.value = "http://localhost:1234"; elements.bindingMode.value = "pin_tab";
		await api.applySettingsForm(); expect(ctx.saveSettings).not.toHaveBeenCalled(); expect(state.backendUrl).toBe("http://127.0.0.1:9477");
		expect(elements.settingsStatus.textContent).toContain("some changes may have applied");
	});
	it("blocks settings changes during a turn", async () => {
		const { api, ctx, state } = setup(); state.chatInFlight = true; await api.applySettingsForm(); expect(ctx.fetch).not.toHaveBeenCalled();
	});
	it("opens directly into Backend and loads tabs without manual refresh", () => {
		const { api, ctx, elements } = setup(); elements.baseUrl.value = "unsaved"; api.openSettings();
		expect(elements.baseUrl.value).toBe("unsaved"); expect(elements.baseUrl.focus).toHaveBeenCalledOnce(); expect(ctx.refreshTabs).toHaveBeenCalledOnce();
	});
});

describe("settings keyboard navigation", () => {
	it("wraps Tab and Shift+Tab within visible controls", () => {
		const { api, ctx, focusOrder } = setup(); ctx.document.activeElement = focusOrder.at(-1);
		const forward = event("Tab"); expect(api.handleSettingsKeydown(forward)).toBe(true);
		expect(focusOrder[0].focus).toHaveBeenCalledOnce(); ctx.document.activeElement = focusOrder[0];
		api.handleSettingsKeydown(event("Tab", { shiftKey: true })); expect(focusOrder.at(-1).focus).toHaveBeenCalledOnce();
	});
	it("leaves ordinary field Tab and IME keys alone", () => {
		const { api } = setup(); expect(api.handleSettingsKeydown(event("Tab"))).toBe(false); expect(api.handleSettingsKeydown(event("Escape", { isComposing: true }))).toBe(false);
	});
	it("Escape closes; Ctrl+Enter saves", () => {
		const { api, ctx } = setup(); api.handleSettingsKeydown(event("Escape")); expect(ctx.closeSettings).toHaveBeenCalledOnce();
		expect(api.handleSettingsKeydown(event("Enter", { ctrlKey: true }))).toBe(true); expect(ctx.fetch).toHaveBeenCalledOnce();
	});
});

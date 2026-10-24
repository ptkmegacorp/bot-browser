import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledExtensionDir } from "../src/config.js";
import {
	OPEN_AGENT_CHAT_COMMAND,
	OPEN_AGENT_CHAT_SHORTCUT,
	openChatOnLaunchEnabled,
	openAgentChatPanel,
	readSidePanelLive,
	resolveOpenChatMethod,
	verifyAgentCdpScope,
	findBundledExtensionId,
} from "../src/chrome/open-agent-chat.js";

vi.mock("node:child_process", () => ({
	execFile: vi.fn(),
}));

vi.mock("playwright", () => ({
	chromium: {
		connectOverCDP: vi.fn(),
	},
}));

vi.mock("../src/chrome/launcher.js", () => ({
	cdpOwnedByProfile: vi.fn(() => true),
}));

vi.mock("../src/chrome/cdp.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/chrome/cdp.js")>();
	return {
		...actual,
		activateCdpTarget: vi.fn(async () => {}),
	};
});

const bundledExtPath = realpathSync.native(bundledExtensionDir());

describe("open-agent-chat helpers", () => {
	const prevOpen = process.env.BOT_BROWSER_OPEN_CHAT;
	const prevMethod = process.env.BOT_BROWSER_OPEN_CHAT_METHOD;

	beforeEach(async () => {
		const { cdpOwnedByProfile } = await import("../src/chrome/launcher.js");
		vi.mocked(cdpOwnedByProfile).mockReturnValue(true);
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.clearAllMocks();
		const { cdpOwnedByProfile } = await import("../src/chrome/launcher.js");
		vi.mocked(cdpOwnedByProfile).mockReturnValue(true);
		if (prevOpen === undefined) delete process.env.BOT_BROWSER_OPEN_CHAT;
		else process.env.BOT_BROWSER_OPEN_CHAT = prevOpen;
		if (prevMethod === undefined) delete process.env.BOT_BROWSER_OPEN_CHAT_METHOD;
		else process.env.BOT_BROWSER_OPEN_CHAT_METHOD = prevMethod;
	});

	it("exports shortcut constants aligned with manifest", () => {
		expect(OPEN_AGENT_CHAT_COMMAND).toBe("open-agent-chat");
		expect(OPEN_AGENT_CHAT_SHORTCUT).toBe("ctrl+shift+y");
	});

	it("defaults launch open-on to enabled", () => {
		delete process.env.BOT_BROWSER_OPEN_CHAT;
		expect(openChatOnLaunchEnabled()).toBe(true);
		process.env.BOT_BROWSER_OPEN_CHAT = "0";
		expect(openChatOnLaunchEnabled()).toBe(false);
	});

	it("resolves open chat method from env", () => {
		delete process.env.BOT_BROWSER_OPEN_CHAT_METHOD;
		expect(resolveOpenChatMethod()).toBe("auto");
		process.env.BOT_BROWSER_OPEN_CHAT_METHOD = "helper";
		expect(resolveOpenChatMethod()).toBe("helper");
	});

	it("verifyAgentCdpScope requires healthy CDP, profile ownership, and page targets", async () => {
		const { cdpOwnedByProfile } = await import("../src/chrome/launcher.js");
		stubCdpFetch();
		expect(await verifyAgentCdpScope()).toBe(true);

		vi.mocked(cdpOwnedByProfile).mockReturnValueOnce(false);
		expect(await verifyAgentCdpScope()).toBe(false);

		vi.mocked(cdpOwnedByProfile).mockReturnValue(true);
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
		expect(await verifyAgentCdpScope()).toBe(false);
	});

	function stubCdpFetch() {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (String(url).includes("/json/list")) {
					return {
						ok: true,
						json: async () => [{ id: "t1", type: "page", url: "http://127.0.0.1/x", title: "" }],
					};
				}
				return { ok: true, json: async () => ({ Browser: "Chrome" }) };
			}),
		);
	}

	it("returns disabled without touching xdotool", async () => {
		process.env.BOT_BROWSER_OPEN_CHAT = "0";
		const { execFile } = await import("node:child_process");
		const result = await openAgentChatPanel();
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe("disabled");
		expect(execFile).not.toHaveBeenCalled();
	});

	it("skips open when live side panel port is connected (not storage)", async () => {
		delete process.env.BOT_BROWSER_OPEN_CHAT;
		stubCdpFetch();

		const worker = {
			url: () => "chrome-extension://extid/background.js",
			evaluate: vi.fn(async () => true),
		};
		const browser = {
			newBrowserCDPSession: vi.fn(async () => ({
				send: vi.fn(async (method: string) => {
					if (method === "Extensions.getExtensions") {
						return {
							extensions: [
								{
									id: "extid",
									name: "Bot Browser",
									enabled: true,
									path: bundledExtPath,
								},
							],
						};
					}
					throw new Error(`unexpected cdp method ${method}`);
				}),
				detach: vi.fn(async () => {}),
			})),
			contexts: () => [{ serviceWorkers: () => [worker], pages: () => [] }],
			close: vi.fn(async () => {}),
		};
		const { chromium } = await import("playwright");
		vi.mocked(chromium.connectOverCDP).mockResolvedValue(browser as never);

		expect(await verifyAgentCdpScope()).toBe(true);
		const result = await openAgentChatPanel();
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.method).toBe("already_visible");
		const { execFile } = await import("node:child_process");
		expect(execFile).not.toHaveBeenCalled();
	});

	it("does not skip when storage would be true but live panel is absent", async () => {
		delete process.env.BOT_BROWSER_OPEN_CHAT;
		process.env.BOT_BROWSER_OPEN_CHAT_METHOD = "helper";
		stubCdpFetch();

		const worker = {
			url: () => "chrome-extension://extid/background.js",
			evaluate: vi
				.fn()
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce({ ok: true, tabId: 7 })
				.mockResolvedValueOnce({ ok: true })
				.mockResolvedValue(true),
		};

		const helperPage = {
			url: () => "chrome-extension://extid/open-panel.html",
			goto: vi.fn(async () => {}),
			isClosed: () => false,
			close: vi.fn(async () => {}),
			locator: vi.fn(() => ({
				waitFor: vi.fn(async () => {}),
				click: vi.fn(async () => {}),
				getAttribute: vi.fn(async () => "ok"),
				textContent: vi.fn(async () => "ok"),
			})),
		};
		const ctx = {
			newPage: vi.fn(async () => helperPage),
			newCDPSession: vi.fn(async () => ({
				send: vi.fn(async () => ({ targetInfo: { targetId: "t1" } })),
				detach: vi.fn(async () => {}),
			})),
			pages: () => [
				{
					url: () => "http://127.0.0.1/x",
					context: () => ctx,
				},
			],
			serviceWorkers: () => [worker],
		};

		const browser = {
			newBrowserCDPSession: vi.fn(async () => ({
				send: vi.fn(async (method: string) => {
					if (method === "Extensions.getExtensions") {
						return {
							extensions: [
								{
									id: "extid",
									enabled: true,
									path: bundledExtPath,
								},
							],
						};
					}
					throw new Error(method);
				}),
				detach: vi.fn(async () => {}),
			})),
			contexts: () => [ctx],
			close: vi.fn(async () => {}),
		};
		const { chromium } = await import("playwright");
		vi.mocked(chromium.connectOverCDP).mockResolvedValue(browser as never);

		const result = await openAgentChatPanel({ verifyTimeoutMs: 800 });
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.method).toBe("helper_click");
		expect(helperPage.close).toHaveBeenCalled();
		expect(ctx.newPage).toHaveBeenCalledTimes(1);
	});

	it("findBundledExtensionId rejects name-only lookalikes and closes CDP client", async () => {
		const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
		vi.stubGlobal("fetch", fetch);
		const close = vi.fn(async () => {});
		const browser = {
			newBrowserCDPSession: vi.fn(async () => ({
				send: vi.fn(async () => ({
					extensions: [{ id: "fake", name: "Bot Browser", enabled: true, path: "/tmp/other" }],
				})),
				detach: vi.fn(async () => {}),
			})),
			close,
		};
		const { chromium } = await import("playwright");
		vi.mocked(chromium.connectOverCDP).mockResolvedValue(browser as never);
		const found = await findBundledExtensionId();
		expect(found).toBeUndefined();
		expect(close).toHaveBeenCalled();
	});

	it("readSidePanelLive returns false when extension context is unavailable", async () => {
		const browser = {
			contexts: () => [{ serviceWorkers: () => [], pages: () => [] }],
			newBrowserCDPSession: vi.fn(async () => ({
				send: vi.fn(async () => ({ targetId: "ephemeral-1" })),
				detach: vi.fn(async () => {}),
			})),
		} as never;
		expect(await readSidePanelLive(browser, "extid")).toBe(false);
	});

	it("open helper path works when service worker is cold (ephemeral extension target)", async () => {
		delete process.env.BOT_BROWSER_OPEN_CHAT;
		process.env.BOT_BROWSER_OPEN_CHAT_METHOD = "helper";
		stubCdpFetch();

		const ephemeralPage = {
			url: () => "chrome-extension://extid/open-panel.html",
			context: () => ctx,
			evaluate: vi
				.fn()
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce({ ok: true, tabId: 12 })
				.mockResolvedValueOnce({ ok: true })
				.mockResolvedValue(true),
		};

		const helperPage = {
			url: () => "chrome-extension://extid/open-panel.html",
			goto: vi.fn(async () => {}),
			isClosed: () => false,
			close: vi.fn(async () => {}),
			locator: vi.fn(() => ({
				waitFor: vi.fn(async () => {}),
				click: vi.fn(async () => {}),
				getAttribute: vi.fn(async () => "ok"),
				textContent: vi.fn(async () => "ok"),
			})),
		};

		const ctx = {
			newPage: vi.fn(async () => helperPage),
			newCDPSession: vi.fn(async () => ({
				send: vi.fn(async () => ({ targetInfo: { targetId: "ephemeral-1" } })),
				detach: vi.fn(async () => {}),
			})),
			pages: () => [ephemeralPage],
			serviceWorkers: () => [],
		};

		const browser = {
			newBrowserCDPSession: vi.fn(async () => ({
				send: vi.fn(async (method: string) => {
					if (method === "Extensions.getExtensions") {
						return {
							extensions: [{ id: "extid", enabled: true, path: bundledExtPath }],
						};
					}
					if (method === "Target.createTarget") return { targetId: "ephemeral-1" };
					if (method === "Target.closeTarget") return {};
					throw new Error(method);
				}),
				detach: vi.fn(async () => {}),
			})),
			contexts: () => [ctx],
			close: vi.fn(async () => {}),
		};
		const { chromium } = await import("playwright");
		vi.mocked(chromium.connectOverCDP).mockResolvedValue(browser as never);

		const result = await openAgentChatPanel({ verifyTimeoutMs: 800 });
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.method).toBe("helper_click");
		expect(browser.newBrowserCDPSession).toHaveBeenCalled();
		expect(ephemeralPage.evaluate).toHaveBeenCalled();
	});

	it("restores exact chrome tab id without CDP URL target activation", async () => {
		delete process.env.BOT_BROWSER_OPEN_CHAT;
		process.env.BOT_BROWSER_OPEN_CHAT_METHOD = "helper";
		stubCdpFetch();
		const { activateCdpTarget } = await import("../src/chrome/cdp.js");

		const restoreTabId = vi.fn();
		const worker = {
			url: () => "chrome-extension://extid/background.js",
			evaluate: vi
				.fn()
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce({ ok: true, tabId: 99 })
				.mockImplementation(async (_fn: unknown, tabId?: number) => {
					if (tabId != null) {
						restoreTabId(tabId);
						return { ok: true };
					}
					return true;
				}),
		};

		const helperPage = {
			url: () => "chrome-extension://extid/open-panel.html",
			goto: vi.fn(async () => {}),
			isClosed: () => false,
			close: vi.fn(async () => {}),
			locator: vi.fn(() => ({
				waitFor: vi.fn(async () => {}),
				click: vi.fn(async () => {}),
				getAttribute: vi.fn(async () => "ok"),
				textContent: vi.fn(async () => "ok"),
			})),
		};

		const dupUrl = "http://127.0.0.1/same";
		const ctx = {
			newPage: vi.fn(async () => helperPage),
			newCDPSession: vi.fn(async () => ({
				send: vi.fn(async () => ({ targetInfo: { targetId: "t-dup-a" } })),
				detach: vi.fn(async () => {}),
			})),
			pages: () => [
				{ url: () => dupUrl, context: () => ctx },
				{ url: () => dupUrl, context: () => ctx },
			],
			serviceWorkers: () => [worker],
		};

		const browser = {
			newBrowserCDPSession: vi.fn(async () => ({
				send: vi.fn(async (method: string) => {
					if (method === "Extensions.getExtensions") {
						return {
							extensions: [{ id: "extid", enabled: true, path: bundledExtPath }],
						};
					}
					throw new Error(method);
				}),
				detach: vi.fn(async () => {}),
			})),
			contexts: () => [ctx],
			close: vi.fn(async () => {}),
		};
		const { chromium } = await import("playwright");
		vi.mocked(chromium.connectOverCDP).mockResolvedValue(browser as never);

		const result = await openAgentChatPanel({ verifyTimeoutMs: 800 });
		expect(result.ok).toBe(true);
		expect(restoreTabId).toHaveBeenCalledWith(99);
		expect(vi.mocked(activateCdpTarget)).not.toHaveBeenCalled();
	});
});

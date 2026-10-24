import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";
import { chromium, type Browser, type Page } from "playwright";
import { getCdpTargetId } from "../browser/cdp-page.js";
import { cdpHealthy, listCdpPages } from "./cdp.js";
import { cdpOwnedByProfile } from "./launcher.js";
import {
	bundledExtensionDir,
	cdpUrl,
	chromeProfileDir,
	DEFAULT_CDP_PORT,
	WM_CLASS,
} from "../config.js";

const execFileAsync = promisify(execFile);

export const OPEN_AGENT_CHAT_COMMAND = "open-agent-chat";
/** Default shortcut registered in extension manifest (chrome://extensions/shortcuts). */
export const OPEN_AGENT_CHAT_SHORTCUT = "ctrl+shift+y";

export type OpenAgentChatResult =
	| { ok: true; method: "shortcut" | "helper_click" | "already_visible"; extensionId: string }
	| { ok: false; code: string; message: string };

export type OpenChatMethod = "auto" | "shortcut" | "helper";

export function resolveOpenChatMethod(): OpenChatMethod {
	const raw = process.env.BOT_BROWSER_OPEN_CHAT_METHOD?.trim().toLowerCase();
	if (raw === "shortcut" || raw === "helper") return raw;
	return "auto";
}

export function openChatOnLaunchEnabled(): boolean {
	return process.env.BOT_BROWSER_OPEN_CHAT !== "0";
}

export function agentChromeProfilePath(): string {
	return chromeProfileDir();
}

function resolvedBundledExtensionDir(): string {
	return realpathSync.native(bundledExtensionDir());
}

/** Agent Chrome CDP on loopback must belong to the bot-browser profile process. */
export async function verifyAgentCdpScope(cdpPort = DEFAULT_CDP_PORT): Promise<boolean> {
	const base = cdpUrl(cdpPort);
	if (!(await cdpHealthy(base))) return false;
	if (!cdpOwnedByProfile(chromeProfileDir(), cdpPort)) return false;
	const pages = await listCdpPages(base);
	return pages.length > 0;
}

export async function findBundledExtensionId(
	cdpPort = DEFAULT_CDP_PORT,
	browser?: Browser,
): Promise<{ id: string; browser: Browser } | undefined> {
	const extDir = resolvedBundledExtensionDir();
	const base = cdpUrl(cdpPort);
	if (!(await cdpHealthy(base))) return undefined;

	const owned = browser ?? (await chromium.connectOverCDP(base, { noDefaults: true }));
	const createdBrowser = !browser;
	try {
		const session = await owned.newBrowserCDPSession();
		let id: string | undefined;
		try {
			const { extensions } = await session.send("Extensions.getExtensions", {});
			const match = extensions?.find((e) => {
				if (!e.enabled || !e.id || !e.path) return false;
				try {
					return realpathSync.native(e.path) === extDir;
				} catch {
					return false;
				}
			});
			if (match?.id) id = match.id;
		} finally {
			await session.detach().catch(() => {});
		}
		if (!id) {
			if (createdBrowser) await owned.close().catch(() => {});
			return undefined;
		}
		return { id, browser: owned };
	} catch {
		if (createdBrowser) await owned.close?.().catch(() => {});
		return undefined;
	}
}

function serviceWorkerForExtension(browser: Browser, extensionId: string) {
	const ctx = browser.contexts()[0];
	if (!ctx) return undefined;
	return ctx.serviceWorkers().find((w) => w.url().includes(extensionId));
}

const EXT_WORKER_POLL_INTERVAL_MS = 100;
const EXT_WORKER_READY_MS = 2500;
const EPHEMERAL_TARGET_TIMEOUT_MS = 5000;

async function waitForServiceWorker(browser: Browser, extensionId: string) {
	const deadline = Date.now() + EXT_WORKER_READY_MS;
	while (Date.now() < deadline) {
		const worker = serviceWorkerForExtension(browser, extensionId);
		if (worker) return worker;
		await new Promise((r) => setTimeout(r, EXT_WORKER_POLL_INTERVAL_MS));
	}
	return undefined;
}

/** Run chrome.* APIs in the bundled extension (service worker or ephemeral background target). */
async function withExtensionEvaluate<T, Arg>(
	browser: Browser,
	extensionId: string,
	evaluator: (arg: Arg) => Promise<T>,
	arg: Arg,
): Promise<T> {
	const worker = await waitForServiceWorker(browser, extensionId);
	if (worker) {
		return (
			worker.evaluate as (fn: (a: Arg) => Promise<T>, a: Arg) => Promise<T>
		)(evaluator, arg);
	}
	return evaluateOnEphemeralExtensionPage(browser, extensionId, evaluator, arg);
}

async function evaluateOnEphemeralExtensionPage<T, Arg>(
	browser: Browser,
	extensionId: string,
	evaluator: (arg: Arg) => Promise<T>,
	arg: Arg,
): Promise<T> {
	const ctx = browser.contexts()[0];
	if (!ctx) throw new Error("no_browser_context");

	const session = await browser.newBrowserCDPSession();
	let targetId: string | undefined;
	try {
		const created = await session.send("Target.createTarget", {
			url: `chrome-extension://${extensionId}/open-panel.html`,
			background: true,
		});
		targetId = created.targetId;

		const deadline = Date.now() + EPHEMERAL_TARGET_TIMEOUT_MS;
		let page: Page | undefined;
		while (Date.now() < deadline) {
			for (const candidate of ctx.pages()) {
				if (!candidate.url().startsWith(`chrome-extension://${extensionId}/`)) continue;
				try {
					const tid = await getCdpTargetId(candidate);
					if (tid === targetId) {
						page = candidate;
						break;
					}
				} catch {
					/* try next */
				}
			}
			if (page) break;
			await new Promise((r) => setTimeout(r, 50));
		}
		if (!page) throw new Error("extension_context_ephemeral_missing");
		return await (
			page.evaluate as (fn: (a: Arg) => Promise<T>, a: Arg) => Promise<T>
		)(evaluator, arg);
	} finally {
		if (targetId) {
			await session.send("Target.closeTarget", { targetId }).catch(() => {});
		}
		await session.detach().catch(() => {});
	}
}

async function withExtensionEvaluateNoArg<T>(
	browser: Browser,
	extensionId: string,
	evaluator: () => Promise<T>,
): Promise<T> {
	const worker = await waitForServiceWorker(browser, extensionId);
	if (worker) return worker.evaluate(evaluator);
	const ctx = browser.contexts()[0];
	if (!ctx) throw new Error("no_browser_context");

	const session = await browser.newBrowserCDPSession();
	let targetId: string | undefined;
	try {
		const created = await session.send("Target.createTarget", {
			url: `chrome-extension://${extensionId}/open-panel.html`,
			background: true,
		});
		targetId = created.targetId;

		const deadline = Date.now() + EPHEMERAL_TARGET_TIMEOUT_MS;
		let page: Page | undefined;
		while (Date.now() < deadline) {
			for (const candidate of ctx.pages()) {
				if (!candidate.url().startsWith(`chrome-extension://${extensionId}/`)) continue;
				try {
					const tid = await getCdpTargetId(candidate);
					if (tid === targetId) {
						page = candidate;
						break;
					}
				} catch {
					/* try next */
				}
			}
			if (page) break;
			await new Promise((r) => setTimeout(r, 50));
		}
		if (!page) throw new Error("extension_context_ephemeral_missing");
		return await page.evaluate(evaluator);
	} finally {
		if (targetId) {
			await session.send("Target.closeTarget", { targetId }).catch(() => {});
		}
		await session.detach().catch(() => {});
	}
}

/** Live MV3 side panel via Chrome context classification (not storage / tab-opened sidepanel.html). */
export async function readSidePanelLive(browser: Browser, extensionId: string): Promise<boolean> {
	try {
		return await withExtensionEvaluateNoArg(browser, extensionId, async () => {
			const chromeApi = (globalThis as unknown as { chrome: { runtime: { getContexts: (q: { contextTypes: string[] }) => Promise<Array<{ contextType: string }>> } } }).chrome;
			const contexts = await chromeApi.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] });
			return contexts.some((c) => c.contextType === "SIDE_PANEL");
		});
	} catch {
		return false;
	}
}

interface CapturedTabIdentity {
	tabId: number;
}

async function captureActiveTabIdentity(
	browser: Browser,
	extensionId: string,
): Promise<CapturedTabIdentity | undefined> {
	const res = await withExtensionEvaluateNoArg(browser, extensionId, async () => {
		const chromeApi = (globalThis as unknown as { chrome: { tabs: { query: (q: object) => Promise<Array<{ id?: number }>> } } }).chrome;
		const [tab] = await chromeApi.tabs.query({ active: true, lastFocusedWindow: true });
		if (!tab?.id) return { ok: false as const };
		return { ok: true as const, tabId: tab.id };
	});
	if (!res?.ok) return undefined;
	return { tabId: res.tabId };
}

async function restoreActiveTabIdentity(
	browser: Browser,
	extensionId: string,
	captured: CapturedTabIdentity,
): Promise<void> {
	await withExtensionEvaluate(
		browser,
		extensionId,
		async (tabId: number) => {
			const chromeApi = (globalThis as unknown as { chrome: { tabs: { update: (id: number, p: { active: boolean }) => Promise<unknown> } } }).chrome;
			try {
				await chromeApi.tabs.update(tabId, { active: true });
				return { ok: true };
			} catch {
				return { ok: false };
			}
		},
		captured.tabId,
	).catch(() => {});
}

async function resolveAgentX11WindowId(wmClass = WM_CLASS): Promise<string | undefined> {
	try {
		const { stdout } = await execFileAsync("xdotool", ["search", "--onlyvisible", "--class", wmClass], {
			timeout: 5000,
		});
		const ids = stdout.trim().split(/\s+/).filter(Boolean);
		return ids[0];
	} catch {
		return undefined;
	}
}

function displayEnv(): string | undefined {
	if (process.env.DISPLAY?.trim()) return process.env.DISPLAY.trim();
	if (process.platform === "linux") return ":0";
	return undefined;
}

export async function dispatchOpenChatShortcut(x11WindowId: string): Promise<void> {
	const display = displayEnv();
	const env = display ? { ...process.env, DISPLAY: display } : process.env;
	await execFileAsync("xdotool", ["windowactivate", "--sync", x11WindowId], { timeout: 5000, env });
	await execFileAsync("xdotool", ["key", "--window", x11WindowId, OPEN_AGENT_CHAT_SHORTCUT], {
		timeout: 5000,
		env,
	});
}

const HELPER_SETTLE_TIMEOUT_MS = 15_000;

async function openViaHelperClick(browser: Browser, extensionId: string): Promise<void> {
	const ctx = browser.contexts()[0];
	if (!ctx) throw new Error("no_browser_context");

	const captured = await captureActiveTabIdentity(browser, extensionId);
	let helper: Page | undefined;
	try {
		helper = await ctx.newPage();
		const helperUrl = `chrome-extension://${extensionId}/open-panel.html`;
		await helper.goto(helperUrl, { waitUntil: "domcontentloaded", timeout: 15_000 });
		await helper.locator("#open:not([disabled])").waitFor({ timeout: 10_000 });
		await helper.locator("#open").click({ timeout: 5000 });
		await helper
			.locator('#status[data-state="ok"], #status[data-state="error"]')
			.waitFor({ timeout: HELPER_SETTLE_TIMEOUT_MS });
		const state = await helper.locator("#status").getAttribute("data-state");
		if (state !== "ok") {
			const detail = (await helper.locator("#status").textContent())?.trim() || "helper_open_failed";
			throw new Error(detail);
		}
	} finally {
		if (helper && !helper.isClosed()) {
			await helper.close().catch(() => {});
		}
		if (captured) {
			await restoreActiveTabIdentity(browser, extensionId, captured);
		}
	}
}

export interface OpenAgentChatOptions {
	cdpPort?: number;
	wmClass?: string;
	verifyTimeoutMs?: number;
	skipIfVisible?: boolean;
}

/**
 * Open the Agent chat side panel on loopback Agent Chrome (bundled extension only).
 */
export async function openAgentChatPanel(options: OpenAgentChatOptions = {}): Promise<OpenAgentChatResult> {
	const cdpPort = options.cdpPort ?? DEFAULT_CDP_PORT;
	const wmClass = options.wmClass ?? WM_CLASS;
	const verifyTimeoutMs = options.verifyTimeoutMs ?? 6000;
	const skipIfVisible = options.skipIfVisible ?? true;

	if (!openChatOnLaunchEnabled()) {
		return { ok: false, code: "disabled", message: "BOT_BROWSER_OPEN_CHAT=0" };
	}

	if (!(await verifyAgentCdpScope(cdpPort))) {
		return {
			ok: false,
			code: "cdp_scope",
			message: `Agent Chrome CDP not owned/ready on ${cdpUrl(cdpPort)}`,
		};
	}

	const found = await findBundledExtensionId(cdpPort);
	if (!found) {
		return {
			ok: false,
			code: "extension_missing",
			message: "Bot Browser extension not loaded on Agent Chrome",
		};
	}

	const { id: extensionId, browser } = found;
	try {
		if (skipIfVisible && (await readSidePanelLive(browser, extensionId))) {
			return { ok: true, method: "already_visible", extensionId };
		}

		const method = resolveOpenChatMethod();
		let usedMethod: "shortcut" | "helper_click" = "helper_click";

		try {
			if (method === "shortcut") {
				const x11Id = await resolveAgentX11WindowId(wmClass);
				if (!x11Id) {
					return {
						ok: false,
						code: "window_missing",
						message: `No visible X11 window with WM_CLASS ${wmClass} (set DISPLAY or use BOT_BROWSER_OPEN_CHAT_METHOD=helper)`,
					};
				}
				await dispatchOpenChatShortcut(x11Id);
				usedMethod = "shortcut";
			} else {
				await openViaHelperClick(browser, extensionId);
				usedMethod = "helper_click";
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return {
				ok: false,
				code: "open_failed",
				message: `Could not open Agent chat: ${message}`,
			};
		}

		const deadline = Date.now() + verifyTimeoutMs;
		while (Date.now() < deadline) {
			if (await readSidePanelLive(browser, extensionId)) {
				return { ok: true, method: usedMethod, extensionId };
			}
			await new Promise((r) => setTimeout(r, 200));
		}

		return {
			ok: false,
			code: "verify_timeout",
			message: "Side panel did not connect (reload extension or press Ctrl+Shift+Y)",
		};
	} finally {
		await browser.close().catch(() => {});
	}
}

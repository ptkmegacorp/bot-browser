import { DEFAULT_CDP_PORT } from "../config.js";
import { findBundledExtensionId, verifyAgentCdpScope } from "./open-agent-chat.js";

type PanelChromeApi = {
	tabs: { getCurrent: () => Promise<unknown> };
	windows: { getCurrent: () => Promise<{ focused: boolean }> };
};

/** Activate the side panel's native WebContents, not just its DOM selection. */
export async function focusAgentComposer(cdpPort = DEFAULT_CDP_PORT): Promise<{ focused: boolean; reason?: string }> {
	if (!await verifyAgentCdpScope(cdpPort)) return { focused: false, reason: "cdp_scope" };
	const found = await findBundledExtensionId(cdpPort);
	if (!found) return { focused: false, reason: "extension_missing" };
	try {
		for (const page of found.browser.contexts()[0]?.pages() ?? []) {
			if (page.url() !== `chrome-extension://${found.id}/sidepanel.html`) continue;
			const eligible = await page.evaluate(async () => {
				const api = (globalThis as unknown as { chrome: PanelChromeApi }).chrome;
				return !await api.tabs.getCurrent() && (await api.windows.getCurrent()).focused &&
					document.visibilityState === "visible" &&
					(document.getElementById("settingsPanel") as HTMLElement)?.hidden;
			}).catch(() => false);
			if (!eligible) continue;
			await page.bringToFront();
			const focused = await page.evaluate(async () => {
				const api = (globalThis as unknown as { chrome: PanelChromeApi }).chrome;
				const input = document.getElementById("message") as HTMLTextAreaElement | null;
				if (!(await api.windows.getCurrent()).focused || document.visibilityState !== "visible" ||
					!(document.getElementById("settingsPanel") as HTMLElement)?.hidden || !input || input.disabled) return false;
				input.focus({ preventScroll: true });
				input.setSelectionRange(input.value.length, input.value.length);
				return document.activeElement === input;
			});
			return { focused };
		}
		return { focused: false, reason: "panel_inactive" };
	} finally {
		await found.browser.close().catch(() => {});
	}
}

import { beforeEach, describe, expect, it, vi } from "vitest";
import { focusAgentComposer } from "../src/chrome/focus-composer.js";
import { findBundledExtensionId, verifyAgentCdpScope } from "../src/chrome/open-agent-chat.js";
vi.mock("../src/chrome/open-agent-chat.js", () => ({ findBundledExtensionId: vi.fn(), verifyAgentCdpScope: vi.fn() }));

function setup(eligible = true) {
	const page = {
		url: () => "chrome-extension://bundled/sidepanel.html",
		evaluate: vi.fn().mockResolvedValueOnce(eligible).mockResolvedValueOnce(true),
		bringToFront: vi.fn(async () => {}),
	};
	const browser = { contexts: () => [{ pages: () => [page] }], close: vi.fn(async () => {}) };
	vi.mocked(verifyAgentCdpScope).mockResolvedValue(true);
	vi.mocked(findBundledExtensionId).mockResolvedValue({ id: "bundled", browser } as never);
	return { page, browser };
}

beforeEach(() => vi.resetAllMocks());
describe("native composer activation", () => {
	it("activates panel WebContents before DOM input focus", async () => {
		const { page, browser } = setup();
		expect(await focusAgentComposer(9555)).toEqual({ focused: true });
		expect(verifyAgentCdpScope).toHaveBeenCalledWith(9555);
		expect(page.bringToFront).toHaveBeenCalledOnce();
		expect(page.bringToFront.mock.invocationCallOrder[0]).toBeLessThan(page.evaluate.mock.invocationCallOrder[1]!);
		expect(browser.close).toHaveBeenCalledOnce();
	});
	it("leaves unfocused windows / settings / extension tabs untouched", async () => {
		const { page } = setup(false);
		expect(await focusAgentComposer()).toEqual({ focused: false, reason: "panel_inactive" });
		expect(page.bringToFront).not.toHaveBeenCalled();
	});
	it("fails closed for unowned CDP", async () => {
		setup(); vi.mocked(verifyAgentCdpScope).mockResolvedValue(false);
		expect(await focusAgentComposer()).toEqual({ focused: false, reason: "cdp_scope" });
		expect(findBundledExtensionId).not.toHaveBeenCalled();
	});
	it("ignores a lookalike extension page", async () => {
		const { page } = setup(); page.url = () => "chrome-extension://lookalike/sidepanel.html";
		expect((await focusAgentComposer()).focused).toBe(false);
		expect(page.evaluate).not.toHaveBeenCalled();
	});
	it("rechecks eligibility after native activation", async () => {
		const { page } = setup(); page.evaluate.mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		expect(await focusAgentComposer()).toEqual({ focused: false });
	});
	it("disconnects CDP after activation failure", async () => {
		const { page, browser } = setup(); page.bringToFront.mockRejectedValueOnce(new Error("closed"));
		await expect(focusAgentComposer()).rejects.toThrow("closed");
		expect(browser.close).toHaveBeenCalledOnce();
	});
});

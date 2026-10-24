import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBindingStore } from "../src/browser/binding.js";
import { BrowserController } from "../src/browser/controller.js";
import { FakeBrowserEngine } from "../src/browser/engines/fake-engine.js";
import * as cdp from "../src/chrome/cdp.js";

const TAB = { id: "target-1", type: "page", url: "http://127.0.0.1:9477/fixtures/welcome.html", title: "Bot Browser" };

/** Mimics Anchortree reporting not-live after cancel while the CDP tab remains open. */
class IdleAfterCancelEngine extends FakeBrowserEngine {
	private idleEngine = false;

	cancel(): void {
		super.cancel();
		this.idleEngine = true;
	}

	async getBindingState() {
		const base = await super.getBindingState();
		if (this.idleEngine) {
			return { ...base, live: false };
		}
		return base;
	}
}

describe("pause keeps tab binding", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("syncLiveBinding stays attached after drainQueuedWork when the CDP tab still exists", async () => {
		vi.spyOn(cdp, "listCdpPages").mockResolvedValue([TAB]);
		const fake = new IdleAfterCancelEngine({
			url: TAB.url,
			title: TAB.title,
			bodyText: "welcome",
		});
		await fake.bind(TAB.id);
		const controller = new BrowserController(new TabBindingStore(), 9333, fake);
		await controller.connect(TAB.id);

		controller.setPaused("manual");
		controller.drainQueuedWork();

		const sync = await controller.syncLiveBinding();
		expect(sync.attached).toBe(true);
		expect(sync.targetId).toBe(TAB.id);
		expect(sync.url).toBe(TAB.url);
		await controller.dispose();
	});
});

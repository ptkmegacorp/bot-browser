import { chromium } from "playwright";
import { bundledExtensionDir, cdpUrl, DEFAULT_CDP_PORT } from "../src/config.ts";

const port = Number(process.env.BOT_BROWSER_CDP_PORT ?? DEFAULT_CDP_PORT);
const base = cdpUrl(port);
const extDir = bundledExtensionDir();

const browser = await chromium.connectOverCDP(base, { noDefaults: true });
const session = await browser.newBrowserCDPSession();
try {
	const { extensions } = await session.send("Extensions.getExtensions", {});
	const ext = extensions?.find((e) => e.path === extDir || e.name === "Bot Browser");
	if (!ext?.id) {
		console.error("reload-extension: Bot Browser not found");
		process.exit(1);
	}
	await session.send("Extensions.loadUnpacked", { path: extDir });
	console.log(`reload-extension: ok (${ext.id})`);
} finally {
	await session.detach().catch(() => {});
	await browser.close();
}

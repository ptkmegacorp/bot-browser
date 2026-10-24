import { openAgentChatPanel } from "../src/chrome/open-agent-chat.ts";

const result = await openAgentChatPanel();
if (!result.ok) {
	console.error(`open-agent-chat: ${result.code}: ${result.message}`);
	process.exit(1);
}
console.log(`open-agent-chat: ok (${result.method}, extension ${result.extensionId})`);

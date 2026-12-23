import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { traceTool } from "../debug-log.js";
import type { BrowserController } from "../browser/controller.js";
import {
	VAULT_MAX_BYTES,
	VaultError,
	vaultDelete,
	vaultList,
	vaultMkdir,
	vaultRead,
	vaultRename,
	vaultWrite,
	type VaultListEntry,
	type VaultWriteMode,
} from "./vault.js";

const Path = Type.String({
	description:
		"Relative path inside the agent vault (e.g. \"notes/site-x.md\"). Absolute paths and .. escapes are rejected.",
});

interface VaultToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: { ok: boolean; blocked?: string } & Record<string, unknown>;
}

function vaultText(lines: string[], details: VaultToolResult["details"]): VaultToolResult {
	return { content: [{ type: "text", text: lines.join("\n") }], details };
}

function blocked(error: unknown): VaultToolResult {
	if (error instanceof VaultError) {
		return vaultText([`blocked: ${error.code}`, error.message], { ok: false, blocked: error.code });
	}
	throw error;
}

function formatEntries(entries: VaultListEntry[]): string {
	if (entries.length === 0) return "(empty)";
	return entries
		.map((e) => `${e.type === "directory" ? "d" : "f"} ${e.name}${e.type === "file" ? ` (${e.sizeBytes}b)` : ""}`)
		.join("\n");
}

/**
 * Sandboxed file tools: the agent's only persistent storage on this device.
 * Everything is confined to the vault root (see vault.ts).
 */
export function createVaultTools(controller: BrowserController): ToolDefinition[] {
	const vaultListTool = defineTool({
		name: "vault_list",
		label: "Vault list",
		description:
			"List a directory in the agent vault (path \".\" = vault root). Shows names, type (d/f), and file sizes.",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "Relative directory path; defaults to the vault root" })),
		}),
		async execute(_id, params) {
			try {
				const result = await vaultList(params.path ?? ".");
				return vaultText(
					[`path: ${result.path}`, formatEntries(result.entries)],
					{ ok: true, entries: result.entries.length },
				);
			} catch (error) {
				return blocked(error);
			}
		},
	});

	const vaultReadTool = defineTool({
		name: "vault_read",
		label: "Vault read",
		description: `Read a UTF-8 text file from the agent vault (max ${VAULT_MAX_BYTES} bytes).`,
		parameters: Type.Object({ path: Path }),
		async execute(_id, params) {
			try {
				const result = await vaultRead(params.path);
				return vaultText(
					[`path: ${result.path} (${result.sizeBytes}b)`, result.content],
					{ ok: true, sizeBytes: result.sizeBytes },
				);
			} catch (error) {
				return blocked(error);
			}
		},
	});

	const vaultWriteTool = defineTool({
		name: "vault_write",
		label: "Vault write",
		description: `Write a UTF-8 text file in the agent vault (max ${VAULT_MAX_BYTES} bytes). Parent directories are created automatically. mode: create (fail if exists), overwrite (default), or append.`,
		parameters: Type.Object({
			path: Path,
			content: Type.String({ description: "UTF-8 text content" }),
			mode: Type.Optional(
				Type.Union([Type.Literal("create"), Type.Literal("overwrite"), Type.Literal("append")], {
					description: "Write mode; defaults to overwrite",
				}),
			),
		}),
		async execute(_id, params) {
			try {
				const result = await vaultWrite(params.path, params.content, (params.mode ?? "overwrite") as VaultWriteMode);
				return vaultText(
					[`wrote ${result.bytesWritten} bytes to ${result.path} (mode: ${result.mode})`],
					{ ok: true, bytesWritten: result.bytesWritten, mode: result.mode },
				);
			} catch (error) {
				return blocked(error);
			}
		},
	});

	const vaultMkdirTool = defineTool({
		name: "vault_mkdir",
		label: "Vault mkdir",
		description: "Create a directory (and parents) in the agent vault.",
		parameters: Type.Object({ path: Path }),
		async execute(_id, params) {
			try {
				const result = await vaultMkdir(params.path);
				return vaultText(
					[result.created ? `created ${result.path}` : `already exists: ${result.path}`],
					{ ok: true, created: result.created },
				);
			} catch (error) {
				return blocked(error);
			}
		},
	});

	const vaultDeleteTool = defineTool({
		name: "vault_delete",
		label: "Vault delete",
		description:
			"Delete a file or empty directory in the agent vault. Pass recursive: true to delete a non-empty directory tree.",
		parameters: Type.Object({
			path: Path,
			recursive: Type.Optional(Type.Boolean({ description: "Delete directory trees; default false" })),
		}),
		async execute(_id, params) {
			try {
				const result = await vaultDelete(params.path, params.recursive ?? false);
				return vaultText(
					[`deleted ${result.kind}: ${result.path}`],
					{ ok: true, kind: result.kind },
				);
			} catch (error) {
				return blocked(error);
			}
		},
	});

	const vaultRenameTool = defineTool({
		name: "vault_rename",
		label: "Vault rename/move",
		description: "Move or rename a file or directory within the agent vault. Fails if the target exists.",
		parameters: Type.Object({
			from: Path,
			to: Type.String({ description: "New relative path inside the vault" }),
		}),
		async execute(_id, params) {
			try {
				const result = await vaultRename(params.from, params.to);
				return vaultText(
					[`moved ${result.from} -> ${result.to}`],
					{ ok: true, from: result.from, to: result.to },
				);
			} catch (error) {
				return blocked(error);
			}
		},
	});

	return [
		vaultListTool,
		vaultReadTool,
		vaultWriteTool,
		vaultMkdirTool,
		vaultDeleteTool,
		vaultRenameTool,
	].map((tool) => {
		const definition = tool as ToolDefinition;
		return {
			...definition,
			execute: (...args: Parameters<ToolDefinition["execute"]>) =>
				traceTool(definition.name, args[1], "sdk", () => controller.getDebugState(), () => definition.execute(...args)),
		};
	});
}

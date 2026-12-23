import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { stateDir } from "../config.js";

/** Hard cap for a single vault read or write (1 MiB). */
export const VAULT_MAX_BYTES = 1024 * 1024;
/** Hard cap for entries returned by a single vault_list call. */
export const VAULT_MAX_LIST_ENTRIES = 500;

/** Error codes surfaced to the agent as `blocked: <code>` lines. */
export type VaultErrorCode =
	| "invalid_path"
	| "path_escape"
	| "not_found"
	| "exists"
	| "not_a_directory"
	| "directory_not_empty"
	| "too_large"
	| "binary"
	| "vault_root";

export class VaultError extends Error {
	readonly code: VaultErrorCode;
	constructor(code: VaultErrorCode, message: string) {
		super(message);
		this.code = code;
		this.name = "VaultError";
	}
}

/**
 * Sandbox root for agent-persisted files. Override with BOT_BROWSER_VAULT_DIR;
 * defaults to <data dir>/state/agent-vault.
 */
export function vaultRoot(): string {
	return process.env.BOT_BROWSER_VAULT_DIR?.trim() || path.join(stateDir(), "agent-vault");
}

async function realpathFromExisting(p: string): Promise<string> {
	try {
		return await fs.realpath(p);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		const parent = path.dirname(p);
		if (parent === p) throw err;
		return path.join(await realpathFromExisting(parent), path.basename(p));
	}
}

/**
 * Resolve an agent-supplied path inside the vault sandbox.
 *
 * Rules: relative only, no NUL bytes, and the fully resolved target (after
 * following symlinks for existing ancestors) must stay under the vault root.
 * Throws VaultError("path_escape") for anything that escapes.
 */
export async function resolveVaultPath(rel: string): Promise<string> {
	if (typeof rel !== "string" || rel.length === 0) {
		throw new VaultError("invalid_path", "path is required");
	}
	if (rel.includes("\0")) {
		throw new VaultError("invalid_path", "path contains a NUL byte");
	}
	const normalized = path.normalize(rel);
	if (
		path.isAbsolute(normalized) ||
		normalized === ".." ||
		normalized.startsWith(`..${path.sep}`)
	) {
		throw new VaultError("path_escape", "path must be relative to the vault root");
	}
	const root = vaultRoot();
	await fs.mkdir(root, { recursive: true });
	const realRoot = await fs.realpath(root);
	const real = await realpathFromExisting(path.resolve(root, normalized));
	if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
		throw new VaultError("path_escape", "path resolves outside the vault");
	}
	return real;
}

async function isVaultRoot(target: string): Promise<boolean> {
	const realRoot = await fs.realpath(vaultRoot());
	return target === realRoot;
}

function assertNotBinary(text: string): void {
	if (text.includes("\0")) {
		throw new VaultError("binary", "binary content is not supported; vault stores UTF-8 text");
	}
}

export interface VaultListEntry {
	name: string;
	type: "file" | "directory" | "other";
	sizeBytes: number;
}

export async function vaultList(rel: string): Promise<{ path: string; entries: VaultListEntry[] }> {
	const target = await resolveVaultPath(rel);
	const stats = await fs.stat(target).catch(() => null);
	if (!stats) throw new VaultError("not_found", `no such path: ${rel || "."}`);
	if (!stats.isDirectory()) {
		return {
			path: rel || ".",
			entries: [{ name: path.basename(target), type: "file", sizeBytes: stats.size }],
		};
	}
	const names = await fs.readdir(target);
	const entries: VaultListEntry[] = [];
	for (const name of names.slice(0, VAULT_MAX_LIST_ENTRIES)) {
		const s: Stats = await fs.lstat(path.join(target, name));
		entries.push({
			name,
			type: s.isDirectory() ? "directory" : s.isFile() ? "file" : "other",
			sizeBytes: s.size,
		});
	}
	entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));
	return { path: rel || ".", entries };
}

export async function vaultRead(rel: string): Promise<{ path: string; content: string; sizeBytes: number }> {
	const target = await resolveVaultPath(rel);
	const stats = await fs.stat(target).catch(() => null);
	if (!stats) throw new VaultError("not_found", `no such file: ${rel}`);
	if (!stats.isFile()) throw new VaultError("not_a_directory", `not a file: ${rel} (use vault_list)`);
	if (stats.size > VAULT_MAX_BYTES) {
		throw new VaultError("too_large", `file is ${stats.size} bytes; cap is ${VAULT_MAX_BYTES}`);
	}
	const content = await fs.readFile(target, "utf8");
	assertNotBinary(content);
	return { path: rel, content, sizeBytes: stats.size };
}

export type VaultWriteMode = "create" | "overwrite" | "append";

export async function vaultWrite(
	rel: string,
	content: string,
	mode: VaultWriteMode = "overwrite",
): Promise<{ path: string; bytesWritten: number; mode: VaultWriteMode }> {
	const target = await resolveVaultPath(rel);
	const existing = await fs.lstat(target).catch(() => null);
	if (existing?.isDirectory()) throw new VaultError("not_a_directory", `path is a directory: ${rel}`);
	if (mode === "create" && existing) throw new VaultError("exists", `file already exists: ${rel}`);
	assertNotBinary(content);
	const encoded = Buffer.byteLength(content, "utf8");
	if (encoded > VAULT_MAX_BYTES) {
		throw new VaultError("too_large", `content is ${encoded} bytes; cap is ${VAULT_MAX_BYTES}`);
	}
	await fs.mkdir(path.dirname(target), { recursive: true });
	if (mode === "append") await fs.appendFile(target, content, "utf8");
	else await fs.writeFile(target, content, "utf8");
	return { path: rel, bytesWritten: encoded, mode };
}

export async function vaultMkdir(rel: string): Promise<{ path: string; created: boolean }> {
	const target = await resolveVaultPath(rel);
	const existing = await fs.lstat(target).catch(() => null);
	if (existing?.isDirectory()) return { path: rel, created: false };
	if (existing) throw new VaultError("exists", `a file already exists at: ${rel}`);
	await fs.mkdir(target, { recursive: true });
	return { path: rel, created: true };
}

export async function vaultDelete(
	rel: string,
	recursive = false,
): Promise<{ path: string; kind: "file" | "directory" }> {
	const target = await resolveVaultPath(rel);
	if (await isVaultRoot(target)) throw new VaultError("vault_root", "cannot delete the vault root");
	const stats = await fs.lstat(target).catch(() => null);
	if (!stats) throw new VaultError("not_found", `no such path: ${rel}`);
	if (stats.isDirectory()) {
		if (recursive) {
			await fs.rm(target, { recursive: true });
		} else {
			const children = await fs.readdir(target);
			if (children.length > 0) {
				throw new VaultError("directory_not_empty", `directory is not empty: ${rel} (pass recursive: true)`);
			}
			await fs.rmdir(target);
		}
		return { path: rel, kind: "directory" };
	}
	await fs.unlink(target);
	return { path: rel, kind: "file" };
}

export async function vaultRename(from: string, to: string): Promise<{ from: string; to: string }> {
	const source = await resolveVaultPath(from);
	const target = await resolveVaultPath(to);
	if (await isVaultRoot(source)) throw new VaultError("vault_root", "cannot move the vault root");
	const sourceStats = await fs.lstat(source).catch(() => null);
	if (!sourceStats) throw new VaultError("not_found", `no such path: ${from}`);
	const targetExists = await fs.lstat(target).catch(() => null);
	if (targetExists) throw new VaultError("exists", `target already exists: ${to}`);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.rename(source, target);
	return { from, to };
}

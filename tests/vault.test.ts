import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	VAULT_MAX_BYTES,
	VaultError,
	resolveVaultPath,
	vaultDelete,
	vaultList,
	vaultMkdir,
	vaultRead,
	vaultRename,
	vaultWrite,
	vaultRoot,
} from "../src/agent/vault.js";

let root: string;
let savedEnv: string | undefined;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "bb-vault-"));
	savedEnv = process.env.BOT_BROWSER_VAULT_DIR;
	process.env.BOT_BROWSER_VAULT_DIR = root;
});

afterEach(() => {
	if (savedEnv === undefined) delete process.env.BOT_BROWSER_VAULT_DIR;
	else process.env.BOT_BROWSER_VAULT_DIR = savedEnv;
	rmSync(root, { recursive: true, force: true });
});

describe("vault sandbox", () => {
	it("root is configurable via env", () => {
		expect(vaultRoot()).toBe(root);
	});

	it("rejects absolute paths", async () => {
		await expect(resolveVaultPath("/etc/passwd")).rejects.toMatchObject({ code: "path_escape" });
	});

	it("rejects .. escapes", async () => {
		await expect(resolveVaultPath("../outside")).rejects.toMatchObject({ code: "path_escape" });
		await expect(resolveVaultPath("a/../../outside")).rejects.toMatchObject({ code: "path_escape" });
	});

	it("rejects symlink escapes", async () => {
		const outside = mkdtempSync(path.join(tmpdir(), "bb-outside-"));
		try {
			await fs.symlink(outside, path.join(root, "link"));
			await expect(resolveVaultPath("link/secret.txt")).rejects.toMatchObject({ code: "path_escape" });
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("resolves nested paths inside the vault", async () => {
		const resolved = await resolveVaultPath("notes/site-x.md");
		expect(resolved).toBe(path.join(root, "notes", "site-x.md"));
	});
});

describe("vault CRUD", () => {
	it("writes, reads, appends, overwrites", async () => {
		await vaultWrite("notes/a.md", "hello");
		expect(await vaultRead("notes/a.md")).toMatchObject({ content: "hello", sizeBytes: 5 });

		await vaultWrite("notes/a.md", " world", "append");
		expect((await vaultRead("notes/a.md")).content).toBe("hello world");

		await vaultWrite("notes/a.md", "bye", "overwrite");
		expect((await vaultRead("notes/a.md")).content).toBe("bye");
	});

	it("create mode fails when file exists", async () => {
		await vaultWrite("x.txt", "a");
		await expect(vaultWrite("x.txt", "b", "create")).rejects.toMatchObject({ code: "exists" });
		await vaultWrite("y.txt", "b", "create");
	});

	it("rejects oversized content", async () => {
		await expect(vaultWrite("big.txt", "x".repeat(VAULT_MAX_BYTES + 1))).rejects.toMatchObject({
			code: "too_large",
		});
	});

	it("rejects binary content", async () => {
		await expect(vaultWrite("bin.txt", "a\0b")).rejects.toMatchObject({ code: "binary" });
	});

	it("lists directories sorted, dirs first", async () => {
		await vaultMkdir("sub");
		await vaultWrite("z.txt", "z");
		await vaultWrite("a.txt", "aa");
		const result = await vaultList(".");
		expect(result.entries.map((e) => e.name)).toEqual(["sub", "a.txt", "z.txt"]);
		expect(result.entries[0].type).toBe("directory");
	});

	it("mkdir is idempotent and mkdirs parents", async () => {
		expect(await vaultMkdir("a/b/c")).toMatchObject({ created: true });
		expect(await vaultMkdir("a/b/c")).toMatchObject({ created: false });
		await vaultWrite("a/b/c/f.txt", "x");
		expect((await vaultList("a/b/c")).entries).toHaveLength(1);
	});

	it("deletes files and empty dirs; recursive for trees", async () => {
		await vaultWrite("f.txt", "x");
		expect(await vaultDelete("f.txt")).toMatchObject({ kind: "file" });

		await vaultMkdir("tree/sub");
		await vaultWrite("tree/sub/f.txt", "x");
		await expect(vaultDelete("tree")).rejects.toMatchObject({ code: "directory_not_empty" });
		expect(await vaultDelete("tree", true)).toMatchObject({ kind: "directory" });
	});

	it("never deletes the vault root", async () => {
		await expect(vaultDelete(".")).rejects.toBeInstanceOf(VaultError);
		await expect(vaultDelete(".", true)).rejects.toMatchObject({ code: "vault_root" });
	});

	it("rename/move with parent creation and target collision", async () => {
		await vaultWrite("old.txt", "data");
		await vaultRename("old.txt", "new/dir.txt");
		expect((await vaultRead("new/dir.txt")).content).toBe("data");
		await expect(vaultRename("new/dir.txt", "new/dir.txt")).rejects.toMatchObject({ code: "exists" });
	});

	it("not_found on missing paths", async () => {
		await expect(vaultRead("missing.txt")).rejects.toMatchObject({ code: "not_found" });
		await expect(vaultList("missing")).rejects.toMatchObject({ code: "not_found" });
	});

	it("does not follow symlinks into writes outside the vault", async () => {
		const outside = mkdtempSync(path.join(tmpdir(), "bb-outside2-"));
		try {
			const outsideFile = path.join(outside, "target.txt");
			writeFileSync(outsideFile, "original");
			await fs.symlink(outsideFile, path.join(root, "sneaky.txt"));
			// Reading through a symlink that resolves outside is blocked.
			await expect(vaultRead("sneaky.txt")).rejects.toMatchObject({ code: "path_escape" });
			expect((await fs.readFile(outsideFile, "utf8"))).toBe("original");
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("rejects writes when the target path is a directory", async () => {
		mkdirSync(path.join(root, "dir"));
		await expect(vaultWrite("dir", "x")).rejects.toMatchObject({ code: "not_a_directory" });
	});
});

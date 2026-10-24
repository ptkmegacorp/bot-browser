import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { repoRoot, stateDir } from "../config.js";

const execFileAsync = promisify(execFile);

export type UpdatePhase = "idle" | "running" | "succeeded" | "failed";

export type UpdateStateFile = {
	phase?: UpdatePhase;
	step?: string;
	message?: string;
	error?: string | null;
	startedAt?: string;
	finishedAt?: string;
};

export type UpdateStatus = {
	git: boolean;
	branch: string | null;
	head: string | null;
	headShort: string | null;
	upstream: string | null;
	behind: number;
	ahead: number;
	dirty: boolean;
	dirtyCount: number;
	fetchError: string | null;
	latestCommits: string[];
	job: UpdateStateFile & { phase: UpdatePhase };
};

const UPDATE_STATE = () => join(stateDir(), "update-state.json");
const UPDATE_LOCK = () => join(stateDir(), "update.lock");
const UPDATE_SCRIPT = () => join(repoRoot(), "scripts", "bb-update.sh");

async function git(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync("git", args, {
		cwd,
		encoding: "utf8",
		maxBuffer: 4 * 1024 * 1024,
	});
	return stdout.trim();
}

async function gitOptional(cwd: string, args: string[]): Promise<string | null> {
	try {
		return await git(cwd, args);
	} catch {
		return null;
	}
}

async function readJobState(): Promise<UpdateStateFile & { phase: UpdatePhase }> {
	const path = UPDATE_STATE();
	if (!existsSync(path)) {
		return { phase: "idle" };
	}
	try {
		const raw = await readFile(path, "utf8");
		const data = JSON.parse(raw) as UpdateStateFile;
		const phase = data.phase ?? "idle";
		return { ...data, phase };
	} catch {
		return { phase: "idle" };
	}
}

export async function getUpdateStatus(fetchRemote = false): Promise<UpdateStatus> {
	const root = repoRoot();
	const job = await readJobState();
	if (!existsSync(join(root, ".git"))) {
		return {
			git: false,
			branch: null,
			head: null,
			headShort: null,
			upstream: null,
			behind: 0,
			ahead: 0,
			dirty: false,
			dirtyCount: 0,
			fetchError: null,
			latestCommits: [],
			job,
		};
	}

	let fetchError: string | null = null;
	if (fetchRemote) {
		try {
			await git(root, ["fetch", "origin"]);
		} catch (err) {
			fetchError = err instanceof Error ? err.message : "fetch_failed";
		}
	}

	const branch = await gitOptional(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
	const head = await gitOptional(root, ["rev-parse", "HEAD"]);
	const headShort = head ? head.slice(0, 8) : null;
	const upstreamRef =
		(await gitOptional(root, ["rev-parse", "@{upstream}"])) ??
		((await gitOptional(root, ["rev-parse", "origin/main"])) ? "origin/main" : null);
	const upstreamLabel =
		(await gitOptional(root, ["rev-parse", "--abbrev-ref", "@{upstream}"])) ??
		(upstreamRef === "origin/main" ? "origin/main" : upstreamRef);

	const porcelain = (await gitOptional(root, ["status", "--porcelain"])) ?? "";
	const dirtyLines = porcelain.split("\n").filter((l) => l.trim().length > 0);

	let behind = 0;
	let ahead = 0;
	const latestCommits: string[] = [];
	if (upstreamRef) {
		const behindStr = await gitOptional(root, ["rev-list", "--count", `HEAD..${upstreamRef}`]);
		const aheadStr = await gitOptional(root, ["rev-list", "--count", `${upstreamRef}..HEAD`]);
		behind = Number(behindStr ?? 0) || 0;
		ahead = Number(aheadStr ?? 0) || 0;
		if (behind > 0) {
			const log = await gitOptional(root, ["log", "--format=%s", "-n", "5", `HEAD..${upstreamRef}`]);
			if (log) latestCommits.push(...log.split("\n").filter(Boolean));
		}
	}

	return {
		git: true,
		branch,
		head,
		headShort,
		upstream: upstreamLabel,
		behind,
		ahead,
		dirty: dirtyLines.length > 0,
		dirtyCount: dirtyLines.length,
		fetchError,
		latestCommits,
		job,
	};
}

export function isUpdateRunning(): boolean {
	if (existsSync(UPDATE_LOCK())) return true;
	return false;
}

export type ApplyUpdateResult =
	| { ok: true }
	| { ok: false; error: string; message?: string };

export async function applyUpdate(opts: {
	chatBusy: boolean;
	agentMode: string;
}): Promise<ApplyUpdateResult> {
	if (opts.chatBusy || opts.agentMode === "running") {
		return { ok: false, error: "agent_busy", message: "Wait for the agent to finish before updating." };
	}
	if (isUpdateRunning()) {
		return { ok: false, error: "update_in_progress", message: "An update is already running." };
	}
	const status = await getUpdateStatus(true);
	if (!status.git) {
		return { ok: false, error: "not_git_repo", message: "This install is not a git clone." };
	}
	if (status.dirty) {
		return {
			ok: false,
			error: "dirty_worktree",
			message: "Commit or stash local changes before updating.",
		};
	}
	if (status.behind < 1) {
		return { ok: false, error: "already_up_to_date", message: "Already on the latest commit." };
	}
	const script = UPDATE_SCRIPT();
	if (!existsSync(script)) {
		return { ok: false, error: "update_script_missing" };
	}

	const lockPath = UPDATE_LOCK();
	const statePath = UPDATE_STATE();
	await writeFile(
		statePath,
		`${JSON.stringify({
			phase: "running",
			step: "queued",
			message: "Update queued",
			startedAt: new Date().toISOString(),
			error: null,
		})}\n`,
		"utf8",
	);
	await writeFile(lockPath, `${process.pid}\n`, "utf8");

	const logPath = join(stateDir(), "update.log");
	const child = spawn("bash", [script], {
		cwd: repoRoot(),
		detached: true,
		stdio: "ignore",
		env: process.env,
	});
	child.on("error", () => {
		void import("node:fs/promises").then((fs) => fs.unlink(UPDATE_LOCK()).catch(() => {}));
	});
	child.unref();

	await writeFile(logPath, `\n=== update requested ${new Date().toISOString()} ===\n`, { flag: "a" });

	return { ok: true };
}

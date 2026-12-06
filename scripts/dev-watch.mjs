/**
 * 一键启动开发环境：
 *   1. npm run content:watch  （内容物化 sync --watch，先启动）
 *   2. npm run dev            （Astro dev server，等内容监听就绪后再启动）
 *
 * 说明：
 * - Astro 7 的 `astro dev` 以后台守护进程方式运行，npm 子进程在守护进程就绪后即正常退出
 *   （code=0），这不是崩溃；停止时要用 `astro dev stop`。
 * - 先启动 content:watch 并等它进入监听状态，是为了避开两个 sync 同时做首次全量物化的
 *   写冲突（Windows 下会 EBUSY）。
 * - Ctrl+C 退出本脚本时会停止 dev 守护进程并结束内容监听。
 *
 * 用法：
 *   node scripts/dev-watch.mjs
 *   或 npm run dev:watch / pnpm dev:watch
 */

import { spawn } from "node:child_process";

const IS_WINDOWS = process.platform === "win32";
const CONTENT_TIMEOUT_MS = 60_000;

const COLOR = { dev: "\x1b[36m", content: "\x1b[35m" };
const RESET = "\x1b[0m";

const children = new Map();
let shuttingDown = false;
let contentReady = false;
let devStarted = false;

function log(name, text) {
	const prefix = name ? `${COLOR[name] ?? ""}[${name}]${RESET} ` : "";
	process.stdout.write(`${prefix}${text}\n`);
}

function run(name, argv) {
	const child = IS_WINDOWS
		? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", argv.join(" ")], { cwd: process.cwd() })
		: spawn(argv[0], argv.slice(1), { cwd: process.cwd() });
	if (name) children.set(name, child);
	return child;
}

function attachOutput(name, child, onLine) {
	const handle = (chunk) => {
		const text = String(chunk).replace(/\r?\n$/, "");
		if (!text) return;
		for (const line of text.split(/\r?\n/)) {
			log(name, line);
			onLine?.(line);
		}
	};
	child.stdout.on("data", handle);
	child.stderr.on("data", handle);
}

function stopDevDaemon() {
	return new Promise((done) => {
		const child = run(null, ["npx astro dev stop"]);
		attachOutput(null, child);
		child.on("exit", () => done());
		setTimeout(done, 15_000).unref?.();
	});
}

async function shutdown(code) {
	if (shuttingDown) return;
	shuttingDown = true;
	if (devStarted) {
		log("", "正在停止 Astro dev 守护进程…");
		await stopDevDaemon();
	}
	for (const child of children.values()) {
		if (child.exitCode === null && child.signalCode === null) child.kill();
	}
	process.exit(code);
}

function startDev() {
	if (devStarted) return;
	devStarted = true;
	const child = run("dev", ["npm run dev"]);
	attachOutput("dev", child, (line) => {
		if (line.includes("Dev server running")) log("dev", "✔ Astro dev 已启动（http://localhost:4321，守护进程模式）");
	});
	child.on("exit", (code, signal) => {
		// astro dev 是守护进程，npm 子进程会正常退出（code=0）；非 0 才算失败
		if (code === 0) {
			log("dev", "启动命令已完成，dev 守护进程继续运行。保持本窗口开启以维持内容监听（Ctrl+C 停止全部）。");
		} else {
			log("dev", `进程退出 (code=${code ?? signal})，正在停止其余进程…`);
			shutdown(code ?? 1);
		}
	});
}

function startContentWatch() {
	const child = run("content", ["npm run content:watch"]);
	attachOutput("content", child, (line) => {
		if (!contentReady && (line.includes("Watching") || line.includes("press Ctrl+C to stop"))) {
			contentReady = true;
			log("content", "✔ 内容监听已就绪，启动 dev…");
			startDev();
		}
	});
	child.on("exit", (code, signal) => {
		log("content", `进程退出 (code=${code ?? signal})，正在停止…`);
		shutdown(code ?? 1);
	});
	// 兜底：首次物化超过 60s 仍未见就绪信号，也照常启动 dev
	setTimeout(() => {
		if (!contentReady && child.exitCode === null) {
			contentReady = true;
			log("content", "等待超时，仍继续启动 dev…");
			startDev();
		}
	}, CONTENT_TIMEOUT_MS).unref?.();
}

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(143));

startContentWatch();

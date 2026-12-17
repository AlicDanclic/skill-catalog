#!/usr/bin/env node
/**
 * Type-check the extension sources against the host's real .d.ts files.
 *
 * Node's type stripping only checks syntax, so this script generates a tsconfig
 * pointing at the installed `pi` package and runs `tsc --noEmit`. It needs
 * network access only when TypeScript is not already cached by npx.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function findPiPackage() {
	const pi = execFileSync("bash", ["-lc", "command -v pi"], { encoding: "utf-8" }).trim();
	if (!pi) throw new Error("pi CLI not found in PATH");
	const bundle = execFileSync("bash", ["-lc", `readlink -f ${JSON.stringify(pi)}`], { encoding: "utf-8" }).trim();
	// .../pi-coding-agent/dist/bundle/cli.js -> package root
	return resolve(dirname(bundle), "..", "..");
}

const piPackage = findPiPackage();
const piTui = join(piPackage, "node_modules", "@earendil-works", "pi-tui", "dist", "index.d.ts");
const nodeTypes = join(piPackage, "node_modules", "@types");

const work = mkdtempSync(join(tmpdir(), "skill-catalog-typecheck-"));
const configPath = join(work, "tsconfig.json");
writeFileSync(
	configPath,
	JSON.stringify(
		{
			compilerOptions: {
				target: "ES2022",
				module: "ESNext",
				moduleResolution: "Bundler",
				allowImportingTsExtensions: true,
				noEmit: true,
				strict: true,
				skipLibCheck: true,
				types: ["node"],
				typeRoots: [nodeTypes],
				baseUrl: root,
				paths: {
					"@earendil-works/pi-coding-agent": [join(piPackage, "dist", "index.d.ts")],
					"@earendil-works/pi-tui": [piTui],
				},
			},
			include: [join(root, "*.ts")],
		},
		null,
		2,
	),
);

let status = 0;
try {
	execFileSync("npx", ["-y", "-p", "typescript@5.7.2", "tsc", "-p", configPath], {
		stdio: "inherit",
	});
	console.log("typecheck: ok");
} catch {
	status = 1;
} finally {
	rmSync(work, { recursive: true, force: true });
}
process.exit(status);

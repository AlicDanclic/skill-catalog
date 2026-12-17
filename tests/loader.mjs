import { pathToFileURL } from "node:url";

/**
 * Resolve the host package `@earendil-works/pi-tui` for standalone Node tests.
 *
 * Pi maps that import to its own copy at runtime. Outside Pi, tests need an
 * explicit path; `tests/run.sh` finds it from the installed `pi` binary and
 * passes it as PI_TUI_ENTRY.
 */
export async function resolve(specifier, context, nextResolve) {
	if (specifier === "@earendil-works/pi-tui") {
		const entry = process.env.PI_TUI_ENTRY;
		if (entry) return { url: pathToFileURL(entry).href, shortCircuit: true };
	}
	return nextResolve(specifier, context);
}

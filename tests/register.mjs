import { register } from "node:module";

// Activated by `node --import ./tests/register.mjs`.
register("./loader.mjs", import.meta.url);

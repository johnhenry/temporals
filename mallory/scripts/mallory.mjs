// Runs the mallory command line with these arguments, from this folder (mallory/).
//   node scripts/mallory.mjs pkg test .
// The mallory command line isn't on npm: set MALLORY_BIN to its bin/mallory.mjs (from a checkout of
// johnhenry/mallory), or have `mallory` on the PATH.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

let warned = false;

/** The command line's path: MALLORY_BIN, or the old VIAFRAME (deprecated; says so once), or undefined. */
export function cliPath(env = process.env) {
  if (env.MALLORY_BIN) return env.MALLORY_BIN;
  if (env.VIAFRAME) {
    if (!warned) {
      warned = true;
      console.error("Note: VIAFRAME is deprecated (the app is now mallory); set MALLORY_BIN to its bin/mallory.mjs instead.");
    }
    return env.VIAFRAME;
  }
  return undefined;
}

export function mallory(args) {
  const cli = cliPath();
  const [cmd, argv] = cli ? [process.execPath, [cli, ...args]] : ["mallory", args];
  const r = spawnSync(cmd, argv, { cwd: HERE, stdio: "inherit" });
  if (r.error) {
    console.error(`Can't run the mallory command line (${r.error.message}). Set MALLORY_BIN to mallory's bin/mallory.mjs.`);
    return 1;
  }
  return r.status ?? 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exit(mallory(process.argv.slice(2)));

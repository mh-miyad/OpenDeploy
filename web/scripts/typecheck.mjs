// Checks the types of our own files. Those in upstream/ stay as they came, with the errors they have
// because parts of them are replaced.
import { spawnSync } from "node:child_process";

const { stdout, status } = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const errors = stdout.split("\n").filter((line) => line.includes("error TS"));
const own = errors.filter((line) => !line.startsWith("upstream/"));
if (own.length || (status && !errors.length)) {
  console.error(own.join("\n") || stdout);
  process.exit(1);
}
console.log("No type errors in our own files");

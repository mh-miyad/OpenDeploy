// Copies the interface of a Dokploy checkout into upstream/. Files there are never edited by hand:
// what OpenDeploy does differently lives in overrides/ under the same path.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dokploy = resolve(process.argv[2] ?? join(web, "../dokploy"));
const app = join(dokploy, "apps/dokploy");
const server = join(dokploy, "packages/server/src");
const out = join(web, "upstream");

const git = (...args) => execFileSync("git", ["-C", dokploy, ...args], { encoding: "utf8" }).trim();
if (git("status", "--porcelain")) throw new Error("The Dokploy checkout has local changes.");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// Everything in a "proprietary" folder has another license and must not be copied.
const allowed = (path) => !path.split(/[\\/]/).includes("proprietary");
cpSync(join(app, "src"), join(out, "src"), {
  recursive: true,
  filter: (path) => allowed(path) && !path.endsWith("routeTree.gen.ts"),
});

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const file = (base) =>
  [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((path) => existsSync(path));

const bases = { "@dokploy/server/": `${server}/`, "@/server/": `${join(app, "server")}/` };
const targets = { "@dokploy/server/": "server", "@/server/": "app-server" };
const copied = new Set();
const missing = new Set();

const copyShared = (prefix, name) => {
  const from = file(join(bases[prefix], name));
  if (!from || !allowed(from)) return missing.add(prefix + name);
  if (copied.has(from)) return;
  copied.add(from);
  const to = join(out, targets[prefix], relative(bases[prefix], from));
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to);
  follow(from, prefix, dirname(relative(bases[prefix], from)));
};

const follow = (path, prefix, dir) => {
  const text = readFileSync(path, "utf8");
  for (const [, typeOnly, names, from] of text.matchAll(
    /(?:import|export)\s+(type\s+)?([^;"]*?)\s*from\s+"([^"]+)"/g,
  )) {
    const parts = names.replace(/[{}]/g, "").split(",").map((n) => n.trim()).filter(Boolean);
    if (typeOnly || (parts.length > 0 && parts.every((n) => n.startsWith("type ")))) continue;
    const own = Object.keys(bases).find((base) => from.startsWith(base));
    if (own) copyShared(own, from.slice(own.length));
    else if (prefix && from.startsWith(".")) copyShared(prefix, join(dir, from).replaceAll("\\", "/"));
  }
};
for (const path of walk(join(out, "src"))) if (/\.tsx?$/.test(path)) follow(path);

cpSync(join(app, "public"), join(out, "public"), { recursive: true, filter: allowed });
cpSync(join(dokploy, "LICENSE.MD"), join(out, "LICENSE.MD"));
const { version } = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
writeFileSync(join(out, "VERSION"), `${version} ${git("rev-parse", "HEAD")}\n`);
console.log(`Dokploy ${version}: ${walk(out).length} files, ${copied.size} shared server files`);
for (const path of copied) console.log("  shared", relative(dokploy, path));
for (const name of missing) console.log("  not found", name);

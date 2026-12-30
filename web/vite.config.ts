import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const root = import.meta.dirname.replaceAll("\\", "/");
const upstream = `${root}/upstream`;
const overrides = `${root}/overrides`;

const ALIASES: [string, string][] = [
	["~/", "src/"],
	["@/server/", "app-server/"],
	["@/components/", "src/components/"],
	["@/lib/", "src/lib/"],
	["@/utils/", "src/utils/"],
	["@dokploy/server/", "server/"],
];
const STUBS = ["posthog-js", "@stripe/stripe-js", "country-flag-icons/react/3x2"];

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
const findFile = (base: string) =>
	["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
		.map((end) => base + end)
		.find(isFile);

/** Resolves the interface from `upstream`, except for files that also exist in `overrides`. */
const layers = (): Plugin => ({
	name: "opendeploy-layers",
	enforce: "pre",
	resolveId(source, importer) {
		if (STUBS.includes(source)) {
			return `${root}/stubs/${source.split("/")[0]?.replace("@", "")}.ts`;
		}
		const [request = "", query] = source.split("?", 2);
		const from = importer?.split("?")[0]?.replaceAll("\\", "/");
		const alias = ALIASES.find(([prefix]) => request.startsWith(prefix));
		let name: string | undefined;
		if (alias) {
			name = alias[1] + request.slice(alias[0].length);
		} else {
			const path = request.startsWith(".")
				? from && resolve(dirname(from), request).replaceAll("\\", "/")
				: request.replaceAll("\\", "/");
			const layer = [upstream, overrides].find((dir) =>
				path?.startsWith(`${dir}/`),
			);
			if (path && layer) name = path.slice(layer.length + 1);
		}
		if (!name) return null;
		const own = findFile(`${overrides}/${name}`);
		// An override that imports its own path wants the original.
		const found =
			own && own !== from ? own : findFile(`${upstream}/${name}`);
		return found ? found + (query ? `?${query}` : "") : null;
	},
});

const BRAND: [RegExp, string][] = [
	[/\bDokploy\b(?!\/)/g, "OpenDeploy"],
	[/https:\/\/github\.com\/[Dd]okploy\/dokploy/g, "https://github.com/mh-miyad/OpenDeploy"],
	[/https:\/\/dokploy\.com\/contact/g, "https://github.com/mh-miyad/OpenDeploy/issues"],
	[/https:\/\/discord\.(?:com\/invite|gg)\/2tBnJ3jDJc/g, "https://github.com/mh-miyad/OpenDeploy/issues"],
	[/of your dokploy server/g, "of your OpenDeploy server"],
];

/** The product is OpenDeploy. Names that are part of the server's interface (`dokploy-network`) stay. */
const brand = (): Plugin => ({
	name: "opendeploy-brand",
	enforce: "pre",
	transform(code, id) {
		if (!id.includes("/upstream/src/") || !/\.tsx?($|\?)/.test(id)) return null;
		const next = BRAND.reduce(
			(text, [from, to]) => text.replace(from, to),
			code,
		);
		return next === code ? null : { code: next, map: null };
	},
});

const PATCHES: Record<string, [string, string][]> = {
	"src/components/layouts/app-sidebar.tsx": [
		["	FolderKanban,\n", "	FolderKanban,\n	FolderOpen,\n"],
		[
			"					)}\n				</Group>\n				<SettingsGroups",
			`					)}
					{permissions?.organization.update && (
						<ItemTooltip label="Files" collapsed={collapsed}>
							<Link
								to="/files"
								{...itemProps(pathname.startsWith("/files"), collapsed)}
							>
								<ItemLabel icon={FolderOpen} label="Files" collapsed={collapsed} />
							</Link>
						</ItemTooltip>
					)}
				</Group>
				<SettingsGroups`,
		],
	],
};

/** Small additions to files that are too large to keep a copy of. */
const patches = (): Plugin => ({
	name: "opendeploy-patches",
	enforce: "pre",
	transform(code, id) {
		const [, name = ""] = id.split("?")[0]?.split("/upstream/") ?? [];
		const changes = PATCHES[name];
		if (!changes) return null;
		let next = code.replaceAll("\r\n", "\n");
		for (const [from, to] of changes) {
			if (next.split(from).length !== 2) {
				this.error(`The patch for ${name} no longer fits: ${from.trim()}`);
			}
			next = next.replace(from, () => to);
		}
		return { code: next, map: null };
	},
});

const backend = process.env.OPENDEPLOY_BACKEND ?? "http://127.0.0.1:3000";
const { version } = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));

export default defineConfig({
	plugins: [
		layers(),
		brand(),
		patches(),
		tanstackRouter({
			target: "react",
			routesDirectory: "./upstream/src/routes",
			generatedRouteTree: "./src/routeTree.gen.ts",
			autoCodeSplitting: true,
		}),
		react(),
		tailwindcss(),
	],
	define: {
		"process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY": '""',
		__OPENDEPLOY_UI__: JSON.stringify(version),
	},
	resolve: { dedupe: ["react", "react-dom", "@tanstack/react-query"] },
	build: {
		chunkSizeWarningLimit: 1200,
		reportCompressedSize: false,
		rollupOptions: {
			onwarn: (warning, warn) => {
				if (warning.code !== "INVALID_ANNOTATION") warn(warning);
			},
		},
	},
	server: {
		port: 5173,
		proxy: Object.fromEntries(
			[
				"/api",
				"/drawer-logs",
				"/listen-deployment",
				"/docker-container-logs",
				"/docker-container-terminal",
				"/terminal",
			].map((path) => [path, { target: backend, ws: true }]),
		),
	},
});

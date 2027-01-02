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
	[/api\.dokploy\.com/g, "api.example.com"],
	[/placeholder=(\{?)"dokploy\/"(\}?)/g, 'placeholder=$1"backups/"$2'],
	[/https:\/\/docs\.dokploy\.com[^"'`\s)]*/g, "https://github.com/mh-miyad/OpenDeploy#readme"],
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
	"server/db/validations/cron.ts": [
		[
			'"Invalid cron expression. Use 5 or 6 fields (e.g. 0 0 * * *) or an alias like @daily"',
			'"Invalid schedule. Use 5 or 6 fields (e.g. 0 3 * * * for every day at 03:00) or an alias like @daily"',
		],
	],
	// Dropped files have no push to Git, so the next version is dropped on the page of the application.
	"src/components/dashboard/project/application-panel.tsx": [
		[
			`import { TransferService } from "~/components/dashboard/shared/transfer-service";
`,
			`import { NewVersion } from "~/components/dashboard/drop/new-version";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
`,
		],
		[
			`					content: (
						<ShowDeployments
							id={applicationId}
							type="application"
							serverId={serverId}
							refreshToken={data?.refreshToken || ""}
							initialOpenId={deployment}
						/>
					),`,
			`					content: (
						<>
							<NewVersion applicationId={applicationId} />
							<ShowDeployments
								id={applicationId}
								type="application"
								serverId={serverId}
								refreshToken={data?.refreshToken || ""}
								initialOpenId={deployment}
							/>
						</>
					),`,
		],
		[
			`					content: <ShowGeneralApplication applicationId={applicationId} />,`,
			`					content: (
						<>
							<NewVersion applicationId={applicationId} />
							<ShowGeneralApplication applicationId={applicationId} />
						</>
					),`,
		],
	],
	// People read a schedule in words more easily than as a cron expression.
	"src/components/dashboard/application/schedules/show-schedules.tsx": [
		[
			`import { api } from "~/utils/api";
`,
			`import { cronInWords } from "~/lib/cron-in-words";
import { api } from "~/utils/api";
`,
		],
		[
			`											<span className="font-mono">
												{schedule.cronExpression}
`,
			`											<span title={schedule.cronExpression}>
												{cronInWords(schedule.cronExpression)}
`,
		],
	],
	"src/components/dashboard/application/volume-backups/show-volume-backups.tsx": [
		[
			`import { api } from "~/utils/api";
`,
			`import { cronInWords } from "~/lib/cron-in-words";
import { api } from "~/utils/api";
`,
		],
		["								volumeBackup.cronExpression,\n", "								cronInWords(volumeBackup.cronExpression),\n"],
	],
	"src/components/dashboard/database/backups/show-backups.tsx": [
		[
			`import { api } from "~/utils/api";
`,
			`import { cronInWords } from "~/lib/cron-in-words";
import { api } from "~/utils/api";
`,
		],
		["								backup.schedule,\n", "								cronInWords(backup.schedule),\n"],
	],
	"src/components/dashboard/services/backup-schedules.tsx": [
		[
			`import { cn } from "~/lib/utils";
`,
			`import { cronInWords } from "~/lib/cron-in-words";
import { cn } from "~/lib/utils";
`,
		],
		[
			"									{preset && <span>{preset.label}</span>}\n",
			"									<span>{preset?.label ?? cronInWords(schedule.schedule)}</span>\n",
		],
	],
	"src/components/dashboard/requests/show-requests.tsx": [
		[
			`import { api, type RouterOutputs } from "~/utils/api";
`,
			`import { cronInWords } from "~/lib/cron-in-words";
import { api, type RouterOutputs } from "~/utils/api";
`,
		],
		[
			'Cleanup · {cronExpression || "0 0 * * *"}\n',
			'Cleanup · {cronInWords(cronExpression || "0 0 * * *")}\n',
		],
	],
	// The button of Dokploy stays silent, whether the invitation was accepted or not.
	"src/routes/accept-invitation/$acceptInvitation.tsx": [
		[
			"await authClient.organization.acceptInvitation({",
			"const { error } = await authClient.organization.acceptInvitation({",
		],
		[
			"invitationId,\n					});",
			"invitationId,\n					});\n					if (error) window.alert(error.message);\n					else window.location.assign(\"/projects\");",
		],
	],
	// OpenDeploy's own card offers the same switch, also without HTTPS, and tells how to connect.
	"src/components/dashboard/settings/sections/profile-section.tsx": [
		[
			'} from "~/components/shared/stacked-card";',
			'} from "~/components/shared/stacked-card";\nimport { McpCard } from "~/components/dashboard/settings/mcp/mcp-card";',
		],
		[
			"<McpBlock canToggle={isCloud === false && data.isInstanceOwner} />",
			"<McpCard />",
		],
	],
	// The server runs as a system service, so there is no container whose logs this could show.
	"src/components/dashboard/settings/servers/actions/show-dokploy-actions.tsx": [
		['<ShowModalLogs appName="dokploy">', '{false && <ShowModalLogs appName="dokploy">'],
		["</ShowModalLogs>", "</ShowModalLogs>}"],
		[
			`\t\t\t\t\t\t\t\t.catch(() => {
\t\t\t\t\t\t\t\t\ttoast.success("Server Reloaded");
\t\t\t\t\t\t\t\t});`,
			`\t\t\t\t\t\t\t\t.catch((error: { data?: { httpStatus?: number } }) => {
\t\t\t\t\t\t\t\t\tif (error?.data?.httpStatus) {
\t\t\t\t\t\t\t\t\t\ttoast.error("Error reloading server");
\t\t\t\t\t\t\t\t\t} else {
\t\t\t\t\t\t\t\t\t\ttoast.success("Server Reloaded");
\t\t\t\t\t\t\t\t\t}
\t\t\t\t\t\t\t\t});`,
		],
	],
	// The server signs in to a bucket with keys only, not with the role of its machine.
	"src/components/dashboard/settings/destination/handle-destinations.tsx": [
		['const canUseKeyless = !isCloud && user?.role === "owner";', "const canUseKeyless = false;"],
	],
	// The server offers the dashboard only on a domain with a password.
	"src/components/dashboard/settings/servers/actions/show-traefik-actions.tsx": [
		[
			'import { toast } from "sonner";\n',
			`import { useState } from "react";
import { toast } from "sonner";
import { Input } from "~/components/ui/input";
`,
		],
		[
			`	const { mutateAsync: toggleDashboard, isPending: toggleDashboardIsLoading } =
`,
			`	const [access, setAccess] = useState({ host: "", username: "", password: "" });
	const { mutateAsync: toggleDashboard, isPending: toggleDashboardIsLoading } =
`,
		],
		[
			`									Traefik dashboard?
								</p>
`,
			`									Traefik dashboard?
								</p>
								{!haveTraefikDashboardPortEnabled &&
									(
										[
											["host", "Domain, such as traefik.example.com", "text"],
											["username", "User name", "text"],
											["password", "Password", "password"],
										] as const
									).map(([key, label, type]) => (
										<Input
											key={key}
											type={type}
											aria-label={label}
											placeholder={label}
											autoComplete={type === "password" ? "new-password" : "off"}
											value={access[key]}
											onChange={(e) => setAccess({ ...access, [key]: e.target.value })}
										/>
									))}
`,
		],
		[
			"										serverId: serverId,\n									}),",
			"										serverId: serverId,\n										...access,\n									}),",
		],
	],
	// Dokploy's list of hosting companies holds its referral links.
	"src/components/dashboard/settings/servers/handle-servers.tsx": [
		["{!isCloudServer && !serverId && (", "{false && ("],
	],
	// Members cannot be limited to single Git providers or servers.
	"src/components/dashboard/settings/users/add-permissions.tsx": [
		['	{ id: "git", label: "Git providers" },\n', ""],
		['	{ id: "servers", label: "Servers" },\n', ""],
	],
	"src/components/dashboard/settings/sections/users-section.tsx": [
		['		{ id: "roles", label: "Roles", visible: isOwnerOrAdmin },\n', ""],
	],
	// Tells the server that a person asked, so that it says why the check failed.
	"src/components/dashboard/settings/web-server/update-server.tsx": [
		[
			"const updateData = await getUpdateData();",
			"const updateData = await getUpdateData({ manual: true } as never);",
		],
		// A check that failed says nothing about the version.
		[
			"setHasCheckedUpdate(true);\n\t\t\tsetIsUpdateAvailable(false);",
			"setHasCheckedUpdate(false);\n\t\t\tsetIsUpdateAvailable(false);",
		],
		[
			`									size="sm"
									onClick={() => onOpenChange?.(true)}`,
			`									size="sm"
									onClick={() => {
										onOpenChange?.(true);
										if (!updateData) void handleCheckUpdates();
									}}`,
		],
	],
	"src/components/layouts/update-server.tsx": [
		[
			'import { api } from "~/utils/api";',
			'import { Button } from "~/components/ui/button";\nimport { api } from "~/utils/api";',
		],
		// A release shows up within a minute, and at once on a page that someone comes back to.
		[
			"AUTO_CHECK_UPDATES_INTERVAL_MINUTES = 7;",
			"AUTO_CHECK_UPDATES_INTERVAL_MINUTES = 1;",
		],
		[
			'if (localStorage.getItem("enableAutoCheckUpdates") !== "true") {',
			'if (document.hidden || localStorage.getItem("enableAutoCheckUpdates") !== "true") {',
		],
		[
			"		checkUpdates();\n\n		return () => {\n			clearUpdatesInterval();\n",
			`		checkUpdates();
		document.addEventListener("visibilitychange", checkUpdates);

		return () => {
			clearUpdatesInterval();
			document.removeEventListener("visibilitychange", checkUpdates);
`,
		],
		['			<button\n				type="button"\n', '			<Button\n				variant="outline"\n				size="sm"\n'],
		[
			'				className="flex h-[34px] items-center gap-2 rounded-md border border-border px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"\n',
			"",
		],
		[
			'<span className="max-md:hidden">Update</span>\n			</button>',
			'<span className="max-md:hidden">Update to {updateData.latestVersion}</span>\n			</Button>',
		],
	],
	// An application is asked for its port, so nobody has to know it.
	"src/components/dashboard/application/domains/handle-domain.tsx": [
		[
			'placeholder="3000"',
			'placeholder={type === "application" ? "Automatic" : "3000"}',
		],
	],
	// The server only accepts people back from GitHub with the proof that it gave them before.
	"src/components/dashboard/settings/git/github/add-github-provider.tsx": [
		[
			"	const { baseUrl, error: githubUrlError } = resolveGithubBaseUrl(githubUrl);\n",
			`	const { baseUrl, error: githubUrlError } = resolveGithubBaseUrl(githubUrl);
	const { data: state, error: stateError } = api.github.setupState.useQuery(
		{ githubUrl: baseUrl },
		{ enabled: !githubUrlError },
	);
`,
		],
		[
			'organizations/${organizationName}/settings/apps/new?state=gh_init:${activeOrganization?.id}:${session?.user?.id ?? ""}`',
			"organizations/${organizationName}/settings/apps/new?state=${state}`",
		],
		[
			'{baseUrl}/settings/apps/new?state=gh_init:${activeOrganization?.id}:${session?.user?.id ?? ""}`',
			"{baseUrl}/settings/apps/new?state=${state}`",
		],
		[
			"			<DialogFooter>\n",
			`			{stateError && (
				<p role="alert" className="text-sm text-destructive">
					{stateError.message}
				</p>
			)}
			<DialogFooter>
`,
		],
		[
			"						!!githubUrlError || (",
			"						!!githubUrlError || !state || (",
		],
	],
	"src/components/dashboard/settings/git/show-git-providers.tsx": [
		[
			"`${gitProvider.github?.githubAppName}/installations/new?state=gh_setup:${gitProvider.github?.githubId}`",
			"`/api/providers/github/authorize?githubId=${gitProvider.github?.githubId}`",
		],
	],
	// The server never sends the secret back, and keeps the saved one when the field is empty.
	"src/components/dashboard/settings/git/gitea/edit-gitea-provider.tsx": [
		[
			'clientSecret: z.string().min(1, "Client Secret is required"),',
			"clientSecret: z.string(),",
		],
	],
	// The server fills in the saved secrets, which the form only has masked.
	"src/components/dashboard/settings/notifications/handle-notifications.tsx": [
		"Slack",
		"Telegram",
		"Discord",
		"Email",
		"Resend",
		"Gotify",
		"Ntfy",
		"Mattermost",
		"Lark",
		"Teams",
		"Custom",
		"Pushover",
	].map((kind) => [
		`await test${kind}Connection({`,
		`await test${kind}Connection({ notificationId: notificationId || undefined,`,
	]),
	"src/components/layouts/sidebar.tsx": [
		[
			'							whitelabeling?.footerText ? "justify-between" : "justify-center",\n',
			'							"justify-between",\n',
		],
		["mt-3 flex h-4 items-center gap-3 px-1", "mt-3 flex items-start gap-3 px-1"],
		[
			"						{whitelabeling?.footerText && (\n",
			"						<MenuCredit />\n						{whitelabeling?.footerText && (\n",
		],
		[
			"{whitelabeling?.footerText ? version : `Version ${version}`}",
			"{version}",
		],
		["	FolderKanban,\n", "	FolderKanban,\n	FolderOpen,\n	Sparkles,\n"],
		[
			'import { api } from "~/utils/api";\n',
			'import { MenuCredit } from "~/components/shared/credit";\nimport { GlassOrb } from "~/components/shared/glass-button";\nimport { api } from "~/utils/api";\n',
		],
		[
			'								className={cn(\n									itemClass(active, collapsed),\n',
			'								className={cn(\n									item.to === "/models" && "glass-button",\n									itemClass(active, collapsed),\n',
		],
		[
			'								<item.icon className="size-4 flex-none text-sidebar-foreground" />\n',
			'								{item.to === "/models" ? (\n									<GlassOrb />\n								) : (\n									<item.icon className="size-4 flex-none text-sidebar-foreground" />\n								)}\n',
		],
		[
			'to: "/home" | "/projects" | "/services" | "/infrastructure";',
			'to: "/home" | "/projects" | "/services" | "/infrastructure" | "/files" | "/models";',
		],
		[
			"	];\n	return items.filter((item) => item.allowed);",
			`		{
			label: "Files",
			icon: FolderOpen,
			to: "/files",
			match: /^\\/files(\\/|$)/,
			allowed: !!permissions?.organization.update,
		},
		{
			label: "AI models",
			icon: Sparkles,
			to: "/models",
			match: /^\\/models(\\/|$)/,
			allowed: !!permissions?.organization.update,
		},
	];
	return items.filter((item) => item.allowed);`,
		],
	],
	"src/components/dashboard/infrastructure/sections.ts": [
		['	"monitoring",\n	"docker",\n', '	"monitoring",\n	"care",\n	"docker",\n'],
		[
			'	docker: "/infrastructure/$serverId/docker",\n',
			'	care: "/infrastructure/$serverId/care",\n	docker: "/infrastructure/$serverId/docker",\n',
		],
		['	docker: "Docker",\n', '	care: "Care",\n	docker: "Docker",\n'],
		[
			"		docker: canReadDocker,\n",
			'		care: role === "owner" || role === "admin",\n		docker: canReadDocker,\n',
		],
	],
	// The guide draws outside of the window, where a click would otherwise close it.
	"src/components/dashboard/infrastructure/infrastructure.tsx": [
		[
			"					if (closeTopStackedPanel()) e.preventDefault();\n",
			`					if (
						document.body.classList.contains("driver-active") ||
						closeTopStackedPanel()
					) {
						e.preventDefault();
					}
`,
		],
	],
	"src/components/dashboard/settings/web-domain.tsx": [
		['placeholder={"dokploy.com"}', 'placeholder={"panel.example.com"}'],
		['placeholder={"Dp4kz@example.com"}', 'placeholder={"you@example.com"}'],
	],
	"src/components/dashboard/projects/dashboard-home.tsx": [
		[
			'import { api } from "~/utils/api";\n',
			'import { DeployModelButton } from "~/components/dashboard/agents/deploy-model-button";\nimport { DropCard } from "~/components/dashboard/drop/drop-card";\nimport { api } from "~/utils/api";\n',
		],
		[
			"				{permissions?.project.create && <HandleProject />}\n",
			"				<DeployModelButton />\n				{permissions?.project.create && <HandleProject />}\n",
		],
		[
			"			<ProjectsStats rows={rows} />\n",
			"			<DropCard />\n\n			<ProjectsStats rows={rows} />\n",
		],
		[
			"					{greeting && auth && (\n",
			`					{auth && projects?.length === 0 ? (
						<span className="truncate">
							Welcome to OpenDeploy{firstName && \`, \${firstName}\`}
						</span>
					) : greeting && auth && (
`,
		],
	],
	"src/components/dashboard/project/add-database.tsx": [
		[
			'import { BillingLink } from "~/components/shared/alert-block";\n',
			`import { DatabaseVersion } from "~/components/dashboard/project/database-version";
import { BillingLink } from "~/components/shared/alert-block";
`,
		],
		[
			'											onValueChange={field.onChange}\n											defaultValue={field.value}\n											className="grid grid-cols-2 gap-2 sm:grid-cols-3"\n',
			`											onValueChange={(type) => {
												field.onChange(type);
												form.setValue("dockerImage", "");
											}}
											defaultValue={field.value}
											className="grid grid-cols-2 gap-2 sm:grid-cols-3"
`,
		],
		[
			'							<FormField\n								control={form.control}\n								name="appName"\n',
			`							<FormField
								control={form.control}
								name="dockerImage"
								render={({ field }) => (
									<DatabaseVersion
										type={type}
										image={field.value}
										onChange={field.onChange}
									/>
								)}
							/>
							<FormField
								control={form.control}
								name="appName"
`,
		],
	],
	"src/components/dashboard/project/database-connection.tsx": [
		[
			'import { Copy, Eye, EyeOff } from "lucide-react";',
			'import { Copy, Eye, EyeOff, ShieldAlert } from "lucide-react";',
		],
		[
			'import { Input } from "~/components/ui/input";\n',
			'import { Input } from "~/components/ui/input";\nimport { Switch } from "~/components/ui/switch";\n',
		],
		[
			"	const revealButton = (\n",
			`	const toggle = async (on: boolean) => {
		setIsSaving(true);
		// For 0 the server chooses a free port.
		await onSavePorts(
			Object.fromEntries(
				ports.map((p, index) => [p.key, on && index === 0 ? 0 : null]),
			),
		)
			.then(() =>
				toast.success(
					\`Public access is \${on ? "on" : "off"}. The database restarts for a moment.\`,
				),
			)
			.catch((error: Error) => toast.error(error.message))
			.finally(() => setIsSaving(false));
	};

	const revealButton = (
`,
		],
		[
			`					<span className="text-xs text-muted-foreground">
						{isExposed ? "Exposed to the internet" : "Not exposed"}
					</span>
`,
			`					<div className="flex items-center gap-3">
						<span className="text-xs text-muted-foreground">
							{isExposed ? "Exposed to the internet" : "Not exposed"}
						</span>
						{canEdit && (
							<Switch
								aria-label="Public access"
								checked={isExposed}
								disabled={isSaving}
								onCheckedChange={toggle}
							/>
						)}
					</div>
`,
		],
		[
			'				<CardContent className="flex flex-col gap-3">\n					<div className="flex flex-wrap items-center gap-2">\n',
			`				<CardContent className="flex flex-col gap-3">
					{!isExposed && (
						<p className="max-w-prose text-[13px] text-muted-foreground">
							Only your apps on this server can connect. Turn public access on
							to connect from your own computer. The database restarts for a
							moment, and its data stays.
						</p>
					)}
					{isExposed && password.length < 16 && (
						<p
							role="alert"
							className="flex max-w-prose gap-2 text-[13px] text-yellow-600 dark:text-yellow-500"
						>
							<ShieldAlert className="mt-0.5 size-4 shrink-0" />
							Anyone on the internet can try passwords here, and this one is
							short. Use at least 16 random characters, or turn public access
							off.
						</p>
					)}
					<div className="flex flex-wrap items-center gap-2">
`,
		],
	],
	"src/components/dashboard/project/compose-panel.tsx": [
		[
			'import { ServiceMonitoring } from "./service-monitoring";\n',
			`import { DatabaseLinks } from "./database-links";
import { ServiceMonitoring } from "./service-monitoring";
`,
		],
		[
			'	const serverId = data?.serverId ?? "";\n',
			`	const { data: databases } = api.compose.databaseLinks.useQuery(
		{ composeId },
		{ refetchInterval: 15000, retry: false },
	);
	const serverId = data?.serverId ?? "";
`,
		],
		[
			'			sections={[\n				{\n					id: "deployments",\n',
			`			sections={[
				{
					id: "connection",
					label: "Connection",
					hidden: !databases?.length,
					content: (
						<DatabaseLinks composeId={composeId} databases={databases ?? []} />
					),
				},
				{
					id: "deployments",
`,
		],
	],
	"src/components/dashboard/project/create-service-dialog.tsx": [
		["	FileDown,\n", "	FileDown,\n	FolderUp,\n"],
		[
			'import { AddApplication } from "~/components/dashboard/project/add-application";\n',
			`import { DropDialog } from "~/components/dashboard/drop/drop-deploy";
import { AddApplication } from "~/components/dashboard/project/add-application";
`,
		],
		[
			'	{\n		label: "Database",\n',
			`	{
		label: "Drop files",
		description: "A folder or zip from your computer, without any settings",
		icon: FolderUp,
		keywords: ["static", "dist", "html", "upload", "zip", "netlify"],
		Form: DropDialog,
	},
	{
		label: "Database",
`,
		],
	],
	"src/components/dashboard/project/empty-canvas.tsx": [
		["	FileInput,\n", "	FileInput,\n	FolderUp,\n"],
		[
			'import { forwardRef } from "react";\n',
			`import { forwardRef } from "react";
import { DropDialog } from "~/components/dashboard/drop/drop-deploy";
`,
		],
		['<div className="grid gap-3 sm:grid-cols-2">', '<div className="grid gap-3 sm:grid-cols-3">'],
		[
			"							<AddTemplate\n",
			`							<DropDialog
								environmentId={environmentId}
								trigger={<ServiceRow icon={FolderUp} title="Drop files" />}
							/>
							<AddTemplate
`,
		],
	],
	"src/components/dashboard/project/add-template.tsx": [
		[
			'import { GithubIcon } from "~/components/icons/data-tools-icons";\n',
			`import { GithubIcon } from "~/components/icons/data-tools-icons";
import {
	CATALOG,
	TemplatePicture,
	TemplateSources,
	useTemplateSources,
} from "~/components/dashboard/project/template-sources";
`,
		],
		[
			`	const [customBaseUrl, setCustomBaseUrl] = useState<string | undefined>(() => {
		if (baseUrl) return baseUrl;
		if (typeof window !== "undefined") {
			return localStorage.getItem(TEMPLATE_BASE_URL_KEY) || undefined;
		}
		return undefined;
	});

	useEffect(() => {
		if (customBaseUrl) {
			localStorage.setItem(TEMPLATE_BASE_URL_KEY, customBaseUrl);
		} else {
			localStorage.removeItem(TEMPLATE_BASE_URL_KEY);
		}
	}, [customBaseUrl]);
`,
			`	const customBaseUrl = baseUrl;
	const [source, setSource] = useState<string>();
	const sources = useTemplateSources(open);
`,
		],
		[
			`				(selectedTags.length === 0 ||
					template.tags.some(`,
			`				(!source || (template.source ?? CATALOG) === source) &&
				(selectedTags.length === 0 ||
					template.tags.some(`,
		],
		[
			`					template.description.toLowerCase().includes(q)) &&`,
			`					template.description.toLowerCase().includes(q) ||
					template.tags.some((tag) => tag.toLowerCase().includes(q))) &&`,
		],
		[
			"	}, [data, deferredQuery, selectedTags, showBookmarksOnly, bookmarkIds]);",
			"	}, [data, deferredQuery, selectedTags, showBookmarksOnly, bookmarkIds, source]);",
		],
		[
			"	}, [deferredQuery, selectedTags, showBookmarksOnly, customBaseUrl]);",
			"	}, [deferredQuery, selectedTags, showBookmarksOnly, source]);",
		],
		["	const imageBase = customBaseUrl || DEFAULT_BASE_URL;\n", ""],
		[
			"						<SourceSettings value={customBaseUrl} onChange={setCustomBaseUrl} />",
			"						<TemplateSources value={source} onChange={setSource} />",
		],
		[
			"								{data.length}\n",
			"								{templates.length === data.length ? data.length : `${templates.length} of ${data.length}`}\n",
		],
		[
			"										logo={`${imageBase}/blueprints/${template.id}/${template.logo}`}",
			`										logo={template.picture}
										from={sources.find((s) => s.sourceId === template.source)?.name}`,
		],
		[
			`					logo={
						selected
							? \`\${imageBase}/blueprints/\${selected.id}/\${selected.logo}\`
							: ""
					}`,
			`					logo={selected?.picture ?? ""}`,
		],
		[
			`		logo,
		bookmarked,
		onSelect,`,
			`		logo,
		from,
		bookmarked,
		onSelect,`,
		],
		[
			`		logo: string;
		bookmarked: boolean;`,
			`		logo: string;
		from?: string;
		bookmarked: boolean;`,
		],
		[
			`					<img
						src={logo}
						alt=""
						loading="lazy"
						decoding="async"
						className="size-6 object-contain"
					/>`,
			`					<TemplatePicture src={logo} className="size-6" />`,
		],
		[
			`						{template.description}
					</span>
				</span>
			</button>`,
			`						{template.description}
					</span>
					{from && (
						<span className="mt-1.5 inline-block max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
							{from}
						</span>
					)}
				</span>
			</button>`,
		],
		[
			`<img src={logo} alt="" className="size-7 object-contain" />`,
			`<TemplatePicture src={logo} className="size-7" />`,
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

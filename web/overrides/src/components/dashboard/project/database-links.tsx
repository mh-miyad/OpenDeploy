import { Link } from "@tanstack/react-router";
import copy from "copy-to-clipboard";
import { Copy, Eye, EyeOff, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { api } from "~/utils/api";

export interface Database {
	service: string;
	label: string;
	user: string;
	password: string | null;
	database: string | null;
	host: string;
	port: number;
	shared: boolean;
	links: Field[];
	publicPort: number | null;
	publicLinks: Field[];
	weak: boolean;
}

interface ServiceNetwork {
	serviceName: string;
	networkIds: string[];
	detachDokployNetwork?: boolean;
	attachDokployNetwork?: boolean;
}

interface Field {
	label: string;
	value: string;
	masked?: string;
}

const MASK = "••••••••";

const FieldList = ({
	fields,
	revealed,
}: {
	fields: Field[];
	revealed: boolean;
}) => (
	<div className="overflow-hidden app-sheet">
		{fields.map(({ label, value, masked }) => (
			<div
				key={label}
				className="grid grid-cols-[80px_minmax(0,1fr)_auto] items-center gap-3 border-b border-border px-3 py-2.5 last:border-b-0 sm:grid-cols-[120px_minmax(0,1fr)_auto] sm:px-4"
			>
				<span className="text-xs text-muted-foreground">{label}</span>
				<span className="truncate font-mono text-[13px]">
					{revealed ? value : (masked ?? value)}
				</span>
				<Button
					variant="ghost"
					size="icon-xs"
					className="text-muted-foreground"
					aria-label={`Copy ${label}`}
					onClick={() => {
						copy(value);
						toast.success(`${label} copied`);
					}}
				>
					<Copy className="size-3.5" />
				</Button>
			</div>
		))}
	</div>
);

const Connection = ({
	composeId,
	database,
}: {
	composeId: string;
	database: Database;
}) => {
	const utils = api.useUtils();
	const [revealed, setRevealed] = useState(false);
	const { data: compose } = api.compose.one.useQuery({ composeId });
	const { data: permissions } = api.user.getPermissions.useQuery();
	const update = api.compose.update.useMutation();
	const redeploy = api.compose.redeploy.useMutation();

	const share = async () => {
		const networks: ServiceNetwork[] = compose?.serviceNetworks ?? [];
		const isThis = (n: ServiceNetwork) => n.serviceName === database.service;
		try {
			await update.mutateAsync({
				composeId,
				serviceNetworks: [
					...networks.filter((n) => !isThis(n)),
					{
						serviceName: database.service,
						networkIds: networks.find(isThis)?.networkIds ?? [],
						detachDokployNetwork: false,
						attachDokployNetwork: true,
					},
				],
			});
			await redeploy.mutateAsync({ composeId });
			toast.success("The database restarts and joins the shared network");
			await utils.compose.one.invalidate({ composeId });
		} catch (error) {
			toast.error((error as Error).message);
		}
	};

	return (
		<section
			aria-label={`${database.label} (${database.service})`}
			className="flex flex-col gap-4"
		>
			<Card>
				<CardHeader className="flex flex-row items-center justify-between gap-4">
					<CardTitle>{database.label}: internal connection</CardTitle>
					<Button
						variant="ghost"
						size="icon-sm"
						className="text-muted-foreground"
						aria-label={revealed ? "Hide secrets" : "Show secrets"}
						onClick={() => setRevealed((v) => !v)}
					>
						{revealed ? (
							<EyeOff className="size-3.5" />
						) : (
							<Eye className="size-3.5" />
						)}
					</Button>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					<FieldList
						fields={[
							{ label: "Host", value: database.host },
							{ label: "Port", value: String(database.port) },
							...(database.user
								? [{ label: "User", value: database.user }]
								: []),
							...(database.password
								? [{ label: "Password", value: database.password, masked: MASK }]
								: []),
							...(database.database
								? [{ label: "Database", value: database.database }]
								: []),
							...database.links,
						]}
						revealed={revealed}
					/>
					{!database.shared && (
						<div className="flex flex-wrap items-center justify-between gap-3">
							<p className="max-w-prose text-[13px] text-muted-foreground">
								Only the services of this Compose file can use this connection.
								{!compose?.isolatedDeployment &&
									" Your other apps can use it too, once the database is in the shared network. It restarts for that, and its data stays."}
							</p>
							{permissions?.service.create && !compose?.isolatedDeployment && (
								<Button
									size="sm"
									isLoading={update.isPending || redeploy.isPending}
									onClick={share}
								>
									Let other apps connect
								</Button>
							)}
						</div>
					)}
				</CardContent>
			</Card>
			<Card>
				<CardHeader className="flex flex-row items-center justify-between gap-4">
					<CardTitle>Public access</CardTitle>
					<span className="text-xs text-muted-foreground">
						{database.publicPort ? "Exposed to the internet" : "Not exposed"}
					</span>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					{!database.publicPort && (
						<p className="max-w-prose text-[13px] text-muted-foreground">
							To connect from your own computer, add{" "}
							<code className="font-mono">
								ports: ["{database.port}:{database.port}"]
							</code>{" "}
							to {database.service} in the Compose file and deploy.
						</p>
					)}
					{database.publicPort &&
						(database.publicLinks.length > 0 ? (
							<FieldList fields={database.publicLinks} revealed={revealed} />
						) : (
							<p className="text-[13px] text-muted-foreground">
								Set the{" "}
								<Link
									to="/settings/$section"
									params={{
										section: compose?.serverId ? "servers" : "web-server",
									}}
									className="underline"
								>
									server IP
								</Link>{" "}
								to get the public connection.
							</p>
						))}
					{database.weak && (
						<p
							role="alert"
							className="flex max-w-prose gap-2 text-[13px] text-yellow-600 dark:text-yellow-500"
						>
							<ShieldAlert className="mt-0.5 size-4 shrink-0" />
							{database.password
								? "Anyone on the internet can try passwords here, and this one is short. Use at least 16 random characters, or remove the port from the Compose file."
								: "This database is open to the internet, and no password was found for it. Set one, or remove the port from the Compose file."}
						</p>
					)}
				</CardContent>
			</Card>
		</section>
	);
};

export const DatabaseLinks = ({
	composeId,
	databases,
}: {
	composeId: string;
	databases: Database[];
}) =>
	databases.map((database) => (
		<Connection
			key={database.service}
			composeId={composeId}
			database={database}
		/>
	));

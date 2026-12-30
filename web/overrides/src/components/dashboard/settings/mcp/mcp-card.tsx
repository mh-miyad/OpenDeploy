import { useState } from "react";
import { toast } from "sonner";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api } from "~/utils/api";

const KEY = "YOUR_API_KEY";

const CLIENTS = [
	{
		id: "claude",
		label: "Claude Code",
		text: (url: string) =>
			`claude mcp add --transport http opendeploy ${url} --header "x-api-key: ${KEY}"`,
	},
	{
		id: "cursor",
		label: "Cursor",
		text: (url: string) =>
			JSON.stringify(
				{ mcpServers: { opendeploy: { url, headers: { "x-api-key": KEY } } } },
				null,
				2,
			),
	},
	{
		id: "vscode",
		label: "VS Code",
		text: (url: string) =>
			JSON.stringify(
				{
					servers: {
						opendeploy: { type: "http", url, headers: { "x-api-key": KEY } },
					},
				},
				null,
				2,
			),
	},
];

export const McpCard = () => {
	const { data, refetch } = api.mcp.status.useQuery();
	const [client, setClient] = useState("claude");
	const save = api.mcp.updateSettings.useMutation();

	if (!data || (!data.enabled && !data.canToggle)) return null;

	const url = `${window.location.origin}/api/mcp`;
	const toggle = async (enabled: boolean) => {
		try {
			await save.mutateAsync({ enabled });
			await refetch();
			toast.success(enabled ? "MCP is on" : "MCP is off");
		} catch (error) {
			toast.error("The setting could not be saved", {
				description: error instanceof Error ? error.message : undefined,
			});
		}
	};

	return (
		<section className="flex flex-col gap-3 border-t py-6">
			<div className="flex items-start justify-between gap-4">
				<div className="space-y-1">
					<h3 className="text-sm font-medium">AI clients (MCP)</h3>
					<p className="text-sm text-muted-foreground">
						Let Claude, Cursor and others manage your services. They sign in with
						an API key from this page and may do what its owner may do.
					</p>
				</div>
				{data.canToggle && (
					<Switch
						aria-label="Turn on MCP"
						checked={data.enabled}
						disabled={save.isPending}
						onCheckedChange={toggle}
					/>
				)}
			</div>
			{data.enabled && (
				<div className="flex flex-col gap-4 rounded-lg border p-4">
					<div className="flex flex-col gap-2">
						<Label htmlFor="mcp-address">Address</Label>
						<Input id="mcp-address" value={url} readOnly enableCopyButton />
					</div>
					{window.location.protocol !== "https:" && (
						<p className="text-xs text-amber-600 dark:text-amber-500">
							This address has no HTTPS, so the key crosses the network in the
							clear. Set a domain on the Web Server page first.
						</p>
					)}
					<Tabs value={client} onValueChange={setClient}>
						<TabsList>
							{CLIENTS.map(({ id, label }) => (
								<TabsTrigger key={id} value={id}>
									{label}
								</TabsTrigger>
							))}
						</TabsList>
						{CLIENTS.map(({ id, text }) => (
							<TabsContent key={id} value={id}>
								<pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
									{text(url)}
								</pre>
							</TabsContent>
						))}
					</Tabs>
				</div>
			)}
		</section>
	);
};

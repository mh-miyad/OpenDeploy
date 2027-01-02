import { ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api } from "~/utils/api";

const Open = ({ href, children }: { href: string; children: ReactNode }) => (
	<Button asChild size="sm" className="w-fit">
		<a
			href={href}
			{...(href.startsWith("https:") && { target: "_blank", rel: "noreferrer" })}
		>
			{children}
			<ExternalLink className="size-4" />
		</a>
	</Button>
);

const Code = ({ children }: { children: string }) => (
	<pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
		{children}
	</pre>
);

const CLIENTS = [
	{
		id: "claude",
		label: "Claude",
		how: () => (
			<>
				<ol className="list-decimal space-y-1 pl-4">
					<li>Copy the address above.</li>
					<li>
						In Claude, choose Add, then Add custom connector, and paste it.
					</li>
					<li>Press Connect. You come back here to allow it.</li>
				</ol>
				<Open href="https://claude.ai/customize/connectors">Open Claude</Open>
			</>
		),
	},
	{
		id: "claude-code",
		label: "Claude Code",
		how: (url: string) => (
			<>
				<p>
					Run this, then type /mcp in Claude Code and choose opendeploy to sign
					in.
				</p>
				<Code>{`claude mcp add --transport http opendeploy ${url}`}</Code>
			</>
		),
	},
	{
		id: "cursor",
		label: "Cursor",
		how: (url: string) => (
			<>
				<p>Cursor opens and asks you to sign in here.</p>
				<Open
					href={`cursor://anysphere.cursor-deeplink/mcp/install?name=opendeploy&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}`}
				>
					Add to Cursor
				</Open>
			</>
		),
	},
	{
		id: "vscode",
		label: "VS Code",
		how: (url: string) => (
			<>
				<p>VS Code opens and asks you to sign in here.</p>
				<Open
					href={`vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "opendeploy", type: "http", url }))}`}
				>
					Add to VS Code
				</Open>
			</>
		),
	},
	{
		id: "key",
		label: "API key",
		how: (url: string) => (
			<>
				<p>
					For programs that cannot open a browser. Create a key on this page and
					send it with every request.
				</p>
				<Code>
					{JSON.stringify(
						{ url, headers: { "x-api-key": "YOUR_API_KEY" } },
						null,
						2,
					)}
				</Code>
			</>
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
						Let Claude, Cursor and others manage your services. You connect them
						by signing in, and they may do what you may do.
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
							This address has no HTTPS, so Claude on the web refuses it and
							others send their access in the clear. Set a domain on the Web
							Server page first.
						</p>
					)}
					<Tabs value={client} onValueChange={setClient}>
						<TabsList className="max-w-full overflow-x-auto">
							{CLIENTS.map(({ id, label }) => (
								<TabsTrigger key={id} value={id}>
									{label}
								</TabsTrigger>
							))}
						</TabsList>
						{CLIENTS.map(({ id, how }) => (
							<TabsContent
								key={id}
								value={id}
								className="flex flex-col gap-3 text-sm text-muted-foreground"
							>
								{how(url)}
							</TabsContent>
						))}
					</Tabs>
				</div>
			)}
		</section>
	);
};

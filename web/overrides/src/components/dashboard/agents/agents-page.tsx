import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import copy from "copy-to-clipboard";
import {
	Bot,
	Code,
	Copy,
	KeyRound,
	MessageCircle,
	Pencil,
	Plus,
	Store,
	Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ShowDeployment } from "~/components/dashboard/application/deployments/show-deployment";
import { AddTemplate } from "~/components/dashboard/project/add-template";
import { DialogAction } from "~/components/shared/dialog-action";
import { GlassButton } from "~/components/shared/glass-button";
import { EmptyState, ListLoader } from "~/components/shared/list-states";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Progress } from "~/components/ui/progress";
import { api } from "~/utils/api";
import { AgentDialog } from "./agent-dialog";
import { ApiDialog } from "./api-dialog";
import { InstallDialog } from "./install-dialog";
import { ModelLogo } from "./model-logo";
import { modelsPage } from "./models-link";
import type { Agent, Installed, Overview } from "./types";

const snippet = (base: string, id: string) =>
	`<script src="${base}/widget.js" data-agent="${id}" defer></script>`;

const closeWidget = () => {
	document.getElementById("opendeploy-agent")?.remove();
	Reflect.deleteProperty(window, "openDeployAgent");
};

const openWidget = (id: string) => {
	closeWidget();
	const script = document.createElement("script");
	script.src = "/widget.js";
	script.dataset.agent = id;
	script.dataset.open = "yes";
	script.onload = () => script.remove();
	document.body.append(script);
};

const ModelRow = ({
	model,
	onApi,
	onMissing,
}: {
	model: Installed;
	onApi: () => void;
	onMissing: () => void;
}) => {
	const { data, error } = api.agents.state.useQuery(
		{ composeId: model.composeId },
		{
			retry: false,
			refetchInterval: (query: { state: { data?: { state: string } } }) =>
				query.state.data?.state === "ready" ? 30_000 : 4000,
		},
	);
	// A list that was loaded while its model was being deleted still has it.
	useEffect(() => {
		if (error) onMissing();
	}, [error, onMissing]);
	const loading = data?.state === "loading";
	const part = loading ? Math.round((data.downloaded / data.bytes) * 100) : 0;
	return (
		<li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
			<ModelLogo model={model.model} />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<Link
					to="/project/$projectId"
					params={{ projectId: model.projectId }}
					search={{
						environmentId: model.environmentId,
						service: model.composeId,
					}}
					className="truncate text-sm font-medium hover:underline"
				>
					{model.name}
				</Link>
				<span className="text-xs text-muted-foreground">
					{model.server}
					{model.voice && ", with voice"}
					{model.host && `, ${model.host}`}
				</span>
			</div>
			{error ? (
				<span className="text-sm text-destructive">{error.message}</span>
			) : loading && data.downloaded > 0 ? (
				<div className="flex items-center gap-3 text-sm text-muted-foreground">
					<Progress value={part} className="h-1.5 w-32" />
					Downloading, {part}%
				</div>
			) : data ? (
				<Badge
					variant={
						loading
							? "yellow"
							: data.state === "ready" && !data.voiceFailed
								? "green"
								: "red"
					}
				>
					{loading
						? "Starting"
						: data.state === "ready"
							? data.voiceFailed
								? "Ready, but its voice cannot start"
								: "Ready"
							: data.state === "failed"
								? "Cannot start, see its log"
								: "Not running"}
				</Badge>
			) : null}
			<Button size="sm" variant="outline" onClick={onApi}>
				<KeyRound className="size-4" />
				Use the API
			</Button>
		</li>
	);
};

const CodeDialog = ({
	agent,
	panelUrl,
	onClose,
}: {
	agent: Agent | null;
	panelUrl: string | null;
	onClose: () => void;
}) => {
	const base = panelUrl ?? window.location.origin;
	const code = agent ? snippet(base, agent.agentId) : "";
	return (
		<Dialog open={!!agent} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Add it to your website</DialogTitle>
					<DialogDescription>
						Paste this line before the end of the body of every page that should
						show the chat.
					</DialogDescription>
				</DialogHeader>
				<pre className="overflow-x-auto rounded-xl bg-muted p-3.5 text-xs">
					{code}
				</pre>
				{!base.startsWith("https://") && (
					<p className="text-sm text-destructive">
						Websites with https cannot load this, because the panel has no https
						address yet. Set a domain under Settings first.
					</p>
				)}
				{agent?.sites.length === 0 && (
					<p className="text-sm text-destructive">
						No website is entered for this chat yet, so it will not answer
						anywhere. Add one with Edit.
					</p>
				)}
				<Button
					className="self-start"
					onClick={() => {
						copy(code);
						toast.success("Copied");
					}}
				>
					<Copy className="size-4" />
					Copy
				</Button>
			</DialogContent>
		</Dialog>
	);
};

export const AgentsPage = () => {
	const { data, error, refetch } = api.agents.overview.useQuery();
	const navigate = useNavigate();
	const { deploy } = useSearch({ strict: false }) as { deploy?: boolean };
	const setInstalling = (open: boolean) =>
		navigate({ ...modelsPage(open), replace: true });
	const [used, setUsed] = useState<Installed | null>(null);
	const [jobId, setJobId] = useState<string>();
	const [edited, setEdited] = useState<Agent | "new" | null>(null);
	const [shown, setShown] = useState<Agent | null>(null);
	const remove = api.agents.remove.useMutation({
		onSuccess: () => {
			closeWidget();
			toast.success("Chat deleted");
			refetch();
		},
		onError: (e: { message: string }) =>
			toast.error("The chat could not be deleted", {
				description: e.message,
			}),
	});
	useEffect(() => closeWidget, []);

	const overview = data as Overview | undefined;
	const hasModel = !!overview?.installed.length;
	const install = (
		<GlassButton onClick={() => setInstalling(true)}>
			Deploy AI model
		</GlassButton>
	);

	return (
		<div className="flex flex-col gap-5 p-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-col gap-1">
					<h1 className="text-xl font-semibold tracking-[-0.01em]">
						AI models
					</h1>
					<p className="text-sm text-muted-foreground">
						Run AI on your own servers, for your websites and apps.
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{overview?.environments[0] && (
						<AddTemplate
							environmentId={overview.environments[0].id}
							trigger={
								<Button variant="outline">
									<Store className="size-4" />
									Marketplace
								</Button>
							}
						/>
					)}
					{hasModel && install}
				</div>
			</div>

			{error ? (
				<EmptyState
					icon={Bot}
					title="Models cannot be shown"
					description={error.message}
				/>
			) : !overview ? (
				<ListLoader rows={3} />
			) : (
				<>
					{hasModel ? (
						<section className="flex flex-col gap-3">
							<h2 className="text-sm font-medium">Deployed models</h2>
							<ul className="app-sheet divide-y">
								{overview.installed.map((model) => (
									<ModelRow
										key={model.composeId}
										model={model}
										onApi={() => setUsed(model)}
										onMissing={refetch}
									/>
								))}
							</ul>
						</section>
					) : (
						<EmptyState
							icon={Bot}
							title="Start with a model"
							description="OpenDeploy checks what your server can carry, shows models from Hugging Face and Ollama that fit, and gives you a working API address."
							action={install}
						/>
					)}
					{(hasModel || overview.agents.length > 0) && (
						<section className="flex flex-col gap-3">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<h2 className="text-sm font-medium">Chats on your websites</h2>
								{hasModel && (
									<Button size="sm" onClick={() => setEdited("new")}>
										<Plus className="size-4" />
										New chat
									</Button>
								)}
							</div>
							{overview.agents.length === 0 ? (
								<EmptyState
									icon={MessageCircle}
									title="No chat yet"
									description="Tell it what it should know, and add it to your website with one line."
								/>
							) : (
								<ul className="app-sheet divide-y">
									{overview.agents.map((agent) => (
										<li
											key={agent.agentId}
											className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center"
										>
											<div className="flex min-w-0 flex-1 flex-col gap-0.5">
												<span className="flex items-center gap-2 text-sm font-medium">
													<span
														className="size-2.5 shrink-0 rounded-full"
														style={{ backgroundColor: agent.color }}
													/>
													<span className="truncate">{agent.name}</span>
													{!agent.enabled && (
														<Badge variant="secondary">Turned off</Badge>
													)}
													{!agent.composeId && (
														<Badge variant="red">Its model was deleted</Badge>
													)}
												</span>
												<span className="truncate text-xs text-muted-foreground">
													{agent.sites.join(", ") || "No website yet"}
												</span>
											</div>
											<div className="flex flex-wrap gap-2">
												<Button
													size="sm"
													variant="outline"
													disabled={!agent.enabled || !agent.composeId}
													onClick={() => openWidget(agent.agentId)}
												>
													<MessageCircle className="size-4" />
													Try it
												</Button>
												<Button
													size="sm"
													variant="outline"
													onClick={() => setShown(agent)}
												>
													<Code className="size-4" />
													Add to website
												</Button>
												<Button
													size="sm"
													variant="outline"
													disabled={!hasModel}
													onClick={() => setEdited(agent)}
												>
													<Pencil className="size-4" />
													Edit
												</Button>
												<DialogAction
													title={`Delete ${agent.name}?`}
													description="The chat disappears from your websites. The model stays installed."
													type="destructive"
													onClick={() =>
														remove.mutate({ agentId: agent.agentId })
													}
												>
													<Button
														size="sm"
														variant="outline"
														aria-label={`Delete ${agent.name}`}
													>
														<Trash2 className="size-4" />
													</Button>
												</DialogAction>
											</div>
										</li>
									))}
								</ul>
							)}
						</section>
					)}
				</>
			)}

			{overview && (
				<InstallDialog
					overview={overview}
					open={!!deploy}
					onClose={() => setInstalling(false)}
					onStarted={(id) => {
						setInstalling(false);
						setJobId(id);
						refetch();
					}}
				/>
			)}
			<AgentDialog
				agent={edited}
				installed={overview?.installed ?? []}
				onClose={() => setEdited(null)}
				onSaved={() => {
					closeWidget();
					setEdited(null);
					refetch();
				}}
			/>
			<ApiDialog model={used} onClose={() => setUsed(null)} />
			<CodeDialog
				agent={shown}
				panelUrl={overview?.panelUrl ?? null}
				onClose={() => setShown(null)}
			/>
			<ShowDeployment
				open={!!jobId}
				logPath={jobId ? `job:${jobId}` : null}
				onClose={() => setJobId(undefined)}
			/>
		</div>
	);
};

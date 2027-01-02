import {
	Cpu,
	ExternalLink,
	HardDrive,
	Loader2,
	MemoryStick,
	Search,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { GlassButton } from "~/components/shared/glass-button";
import { SwitchRow } from "~/components/shared/switch-row";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";
import { ModelLogo } from "./model-logo";
import {
	type Fit,
	gb,
	type Hardware,
	type Model,
	type Option,
	type Overview,
} from "./types";

const LEVELS = {
	good: { label: "Fits well", variant: "green" },
	slow: { label: "Slow answers", variant: "yellow" },
	tight: { label: "Tight", variant: "yellow" },
	no: { label: "Does not fit", variant: "red" },
} as const;

const Choice = ({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: string;
	options: Option[];
	onChange: (value: string) => void;
}) => (
	<div className="flex min-w-0 flex-1 flex-col gap-2">
		<Label>{label}</Label>
		<Select value={value} onValueChange={onChange}>
			<SelectTrigger className="w-full" aria-label={label}>
				<SelectValue placeholder="Choose" />
			</SelectTrigger>
			<SelectContent>
				{options.map(({ id, name }) => (
					<SelectItem key={id} value={id}>
						{name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	</div>
);

const count = new Intl.NumberFormat("en", { notation: "compact" });

const day = new Intl.DateTimeFormat("en", {
	dateStyle: "medium",
	timeZone: "UTC",
});

const NEW_PROJECT = "new";
const SOURCES = [
	{ id: "huggingface", name: "Hugging Face" },
	{ id: "ollama", name: "Ollama" },
];
const ORDERS = [
	{ id: "popular", name: "Most used" },
	{ id: "newest", name: "Newest" },
];

const isOllama = (model: Model) => model.id.startsWith("ollama:");

const ModelChoice = ({ model, fit }: { model: Model; fit?: Fit }) => (
	<label
		htmlFor={`model-${model.id}`}
		className="app-choice flex cursor-pointer items-start gap-3 rounded-xl p-3.5 has-disabled:cursor-not-allowed has-disabled:opacity-60"
	>
		<RadioGroupItem
			id={`model-${model.id}`}
			value={model.id}
			disabled={!fit || fit.level === "no"}
			className="mt-3"
		/>
		<ModelLogo model={model.id} />
		<span className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
			<span className="flex flex-wrap items-center gap-2 font-medium">
				<span className="break-all">{model.name}</span>
				{fit && (
					<Badge variant={LEVELS[fit.level].variant}>
						{LEVELS[fit.level].label}
					</Badge>
				)}
			</span>
			<span className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
				<span>{gb(model.bytes / 1_048_576)} download</span>
				{model.downloads !== null && (
					<span>
						{count.format(model.downloads)} downloads
						{!isOllama(model) && " a month"}
					</span>
				)}
				{model.published && (
					<span>
						{isOllama(model) ? "Updated" : "Published"}{" "}
						{day.format(new Date(model.published))}
					</span>
				)}
				{model.license && <span>License: {model.license}</span>}
				{model.page && (
					<a
						href={model.page}
						target="_blank"
						rel="noreferrer"
						className="flex items-center gap-1 hover:underline"
					>
						{isOllama(model) ? "Ollama" : model.id.split("/")[0]}
						<ExternalLink className="size-3" />
					</a>
				)}
			</span>
			{model.about && (
				<span className="text-muted-foreground">{model.about}</span>
			)}
			{fit && fit.level !== "good" && <span>{fit.text}</span>}
		</span>
	</label>
);

interface Props {
	overview: Overview;
	open: boolean;
	onClose: () => void;
	onStarted: (jobId?: string) => void;
}

export const InstallDialog = ({
	overview,
	open,
	onClose,
	onStarted,
}: Props) => {
	const [server, setServer] = useState("");
	const [environment, setEnvironment] = useState("");
	const [voice, setVoice] = useState(false);
	const [language, setLanguage] = useState("en");
	const [source, setSource] = useState("huggingface");
	const [order, setOrder] = useState("popular");
	const [isPublic, setIsPublic] = useState(true);
	const [host, setHost] = useState("");
	const [chosen, setChosen] = useState("");
	const [typed, setTyped] = useState("");
	const [search, setSearch] = useState("");
	const serverId = server || overview.servers[0]?.id || "";
	const projects = overview.environments.length
		? overview.environments
		: [{ id: NEW_PROJECT, name: "A new project" }];
	const environmentId = environment || projects[0]?.id || "";

	useEffect(() => {
		const timer = setTimeout(() => setSearch(typed.trim()), 500);
		return () => clearTimeout(timer);
	}, [typed]);
	useEffect(() => {
		if (open) setChosen("");
	}, [open]);

	const check = api.agents.hardware.useQuery(
		{ serverId },
		{ enabled: open && !!serverId, retry: false },
	);
	const hardware = check.data as Hardware | undefined;
	const hub = api.agents.hub.useQuery(
		{ serverId, search, source, order },
		{ enabled: open && !!serverId, retry: false, staleTime: 5 * 60_000 },
	);
	const found = (hub.data ?? []) as { model: Model; fits: Fit[] }[];

	const pick = (fits: Fit[] | undefined, id: string) =>
		fits?.find((fit) => fit.model === id && fit.voice === voice);
	const own = overview.models.map((model) => ({
		model,
		fit: pick(hardware?.fits, model.id),
	}));
	const others = found.map(({ model, fits }) => ({
		model,
		fit: pick(fits, model.id),
	}));
	const usable = [...own, ...others].filter(
		({ fit }) => fit && fit.level !== "no",
	);
	const model =
		usable.find(({ model }) => model.id === chosen)?.model.id ??
		usable[0]?.model.id ??
		"";

	const install = api.agents.install.useMutation({
		onSuccess: ({ jobId }: { jobId?: string }) => onStarted(jobId),
		onError: (e: { message: string }) =>
			toast.error("The model could not be deployed", {
				description: e.message,
			}),
	});

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Deploy an AI model</DialogTitle>
					<DialogDescription>
						OpenDeploy checks the server and shows only models that run on it.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4 sm:flex-row">
					<Choice
						label="Server"
						value={serverId}
						options={overview.servers}
						onChange={setServer}
					/>
					<Choice
						label="Project"
						value={environmentId}
						options={projects}
						onChange={setEnvironment}
					/>
				</div>

				{check.error ? (
					<p role="alert" className="text-sm text-destructive">
						The server could not be checked: {check.error.message}
					</p>
				) : !hardware ? (
					<p className="flex items-center gap-2 text-sm text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Checking what this server can carry
					</p>
				) : (
					<>
						<ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
							<li className="flex items-center gap-1.5">
								<Cpu className="size-4" />
								{hardware.facts.cores} × {hardware.facts.cpu}
							</li>
							<li className="flex items-center gap-1.5">
								<MemoryStick className="size-4" />
								{gb(hardware.facts.memoryFree)} of {gb(hardware.facts.memory)}{" "}
								memory free
							</li>
							<li className="flex items-center gap-1.5">
								<HardDrive className="size-4" />
								{gb(hardware.facts.diskFree)} disk free
							</li>
						</ul>
						<RadioGroup
							value={model}
							onValueChange={setChosen}
							aria-label="Model"
							className="gap-3"
						>
							<h3 className="text-sm font-medium">Recommended</h3>
							{own.map((entry) => (
								<ModelChoice key={entry.model.id} {...entry} />
							))}
							<h3 className="pt-1 text-sm font-medium">All models</h3>
							<div className="flex flex-col gap-3 sm:flex-row sm:items-end">
								<Choice
									label="From"
									value={source}
									options={SOURCES}
									onChange={setSource}
								/>
								<Choice
									label="Show first"
									value={order}
									options={ORDERS}
									onChange={setOrder}
								/>
								<div className="relative sm:w-64">
									<Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
									<Input
										type="search"
										aria-label="Search models"
										placeholder="Name or link of a model"
										className="pl-8"
										value={typed}
										onChange={(e) => setTyped(e.target.value)}
									/>
								</div>
							</div>
							<div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
								{hub.error ? (
									<p role="alert" className="text-sm text-destructive">
										{hub.error.message}
									</p>
								) : hub.isFetching ? (
									<p className="flex items-center gap-2 text-sm text-muted-foreground">
										<Loader2 className="size-4 animate-spin" />
										Looking for models that fit
									</p>
								) : others.length === 0 ? (
									<p className="text-sm text-muted-foreground">
										No model that fits on this server was found.
									</p>
								) : (
									others.map((entry) => (
										<ModelChoice key={entry.model.id} {...entry} />
									))
								)}
							</div>
						</RadioGroup>
						<div className="app-choice divide-y rounded-xl">
							<SwitchRow
								label="Public API address"
								description="Your apps reach the model over a domain, with a secret key."
								checked={isPublic}
								onCheckedChange={setIsPublic}
							/>
							{isPublic && (
								<div className="flex flex-col gap-2 px-4 py-3">
									<Label htmlFor="model-host">Domain</Label>
									<Input
										id="model-host"
										placeholder="ai.example.com"
										value={host}
										onChange={(e) => setHost(e.target.value)}
									/>
									<p className="text-xs text-muted-foreground">
										{host.trim()
											? "Point this domain to the server first. It gets an https certificate."
											: "Left empty, you get a free test address without https. Use your own domain for real work, because the key is not encrypted on the way otherwise."}
									</p>
								</div>
							)}
							<SwitchRow
								label="Read answers aloud"
								description="Adds a voice for the chats on your websites. Takes about 1.3 GB more disk space and 0.6 GB more memory."
								checked={voice}
								onCheckedChange={setVoice}
							/>
							{voice && (
								<div className="px-4 py-3">
									<Choice
										label="Language of the voice"
										value={language}
										options={overview.languages}
										onChange={setLanguage}
									/>
								</div>
							)}
						</div>
					</>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<GlassButton
						disabled={!model || install.isPending}
						onClick={() =>
							install.mutate({
								serverId,
								environmentId:
									environmentId === NEW_PROJECT ? "" : environmentId,
								model,
								voice,
								language,
								public: isPublic,
								host: isPublic ? host : "",
							})
						}
					>
						{install.isPending ? "Starting" : "Deploy"}
					</GlassButton>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

import { Link } from "@tanstack/react-router";
import copy from "copy-to-clipboard";
import {
	CircleCheck,
	CircleX,
	Copy,
	ExternalLink,
	FolderUp,
	Loader2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText, formatSize } from "~/components/dashboard/files/types";
import {
	droppedFiles,
	type Upload,
} from "~/components/dashboard/files/use-file-actions";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Progress } from "~/components/ui/progress";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import {
	type Dropped,
	isSkipped,
	read,
	type Started,
	send,
} from "./dropped";

const NEW_PROJECT = "new";

interface Existing {
	applicationId: string;
	name: string;
}

type Step =
	| { at: "waiting"; problem?: string }
	| { at: "reading" }
	| { at: "asking"; dropped: Dropped; same: Existing }
	| { at: "sending"; dropped: Dropped; part: number }
	| { at: "deploying"; started: Started };

const isFiles = (event: DragEvent) =>
	!!event.dataTransfer?.types.includes("Files");

/** While this is shown, files may be dropped anywhere on the page. */
const useDrop = (onDrop: (data: DataTransfer) => void, enabled: boolean) => {
	const [isOver, setIsOver] = useState(false);
	useEffect(() => {
		if (!enabled) return;
		const over = (event: DragEvent) => {
			if (!isFiles(event)) return;
			event.preventDefault();
			setIsOver(true);
		};
		const leave = (event: DragEvent) => {
			if (!event.relatedTarget) setIsOver(false);
		};
		const drop = (event: DragEvent) => {
			if (!isFiles(event) || !event.dataTransfer) return;
			setIsOver(false);
			// Another place on the page took the files already.
			if (event.defaultPrevented) return;
			event.preventDefault();
			onDrop(event.dataTransfer);
		};
		window.addEventListener("dragover", over);
		window.addEventListener("dragleave", leave);
		window.addEventListener("drop", drop);
		return () => {
			window.removeEventListener("dragover", over);
			window.removeEventListener("dragleave", leave);
			window.removeEventListener("drop", drop);
			setIsOver(false);
		};
	}, [onDrop, enabled]);
	return isOver;
};

const Result = ({
	started,
	isInside,
	onAgain,
}: {
	started: Started;
	isInside: boolean;
	onAgain: () => void;
}) => {
	const utils = api.useUtils();
	const { data: job } = api.job.one.useQuery(
		{ jobId: started.jobId },
		{
			enabled: !!started.jobId,
			refetchInterval: (query: { state: { data?: { status: string } } }) =>
				query.state.data && query.state.data.status !== "running"
					? false
					: 1500,
		},
	);
	const log: string = job?.log ?? "";
	const kind = /^Found: (.+)\.$/m.exec(log)?.[1];
	const notes = [...log.matchAll(/^Note: (.+)$/gm)].map((note) => note[1]);
	const isLive = job?.status === "done";
	const hasFailed = !!job && !isLive && job.status !== "running";

	useEffect(() => {
		if (isLive || hasFailed) {
			utils.project.all.invalidate();
			utils.environment.one.invalidate();
			utils.application.one.invalidate();
			utils.deployment.invalidate();
		}
	}, [isLive, hasFailed, utils]);

	return (
		<div className="flex flex-col gap-4" aria-live="polite">
			<div className="flex items-start gap-3">
				{isLive ? (
					<CircleCheck className="mt-0.5 size-5 shrink-0 text-green-500" />
				) : hasFailed ? (
					<CircleX className="mt-0.5 size-5 shrink-0 text-destructive" />
				) : (
					<Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-muted-foreground" />
				)}
				<div className="flex min-w-0 flex-col gap-0.5">
					<p className="font-medium">
						{isLive
							? isInside
								? `The new version of ${started.name} is live`
								: `${started.name} is live`
							: hasFailed
								? `${started.name} could not be deployed`
								: `Deploying ${started.name}`}
					</p>
					<p className="text-sm text-muted-foreground">
						{hasFailed
							? isInside
								? "The log under Deployments says why. Visitors get the version before again."
								: "The log of the application says why."
							: kind
								? `Recognised as: ${kind}`
								: "Finding out what it is"}
					</p>
				</div>
			</div>
			{isLive && started.url && (
				<div className="flex flex-wrap items-center gap-2">
					<a
						href={started.url}
						target="_blank"
						rel="noreferrer"
						className="min-w-0 break-all font-mono text-sm underline underline-offset-4"
					>
						{started.url}
					</a>
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label="Copy the address"
						onClick={() => {
							copy(started.url ?? "");
							toast.success("Address copied");
						}}
					>
						<Copy className="size-4" />
					</Button>
				</div>
			)}
			{[...started.warnings, ...notes].map((note) => (
				<p key={note} className="text-sm text-muted-foreground">
					{note}
				</p>
			))}
			<div className="flex flex-wrap gap-2">
				{isLive && started.url && (
					<Button size="sm" asChild>
						<a href={started.url} target="_blank" rel="noreferrer">
							<ExternalLink className="size-4" />
							Open
						</a>
					</Button>
				)}
				{!isInside && (
					<Button size="sm" variant="outline" asChild>
						<Link
							to="/project/$projectId"
							params={{ projectId: started.projectId }}
							search={{
								environmentId: started.environmentId,
								service: started.applicationId,
								tab: hasFailed ? "deployments" : isLive ? "domains" : undefined,
							}}
						>
							{hasFailed
								? "Show the log"
								: isLive
									? "Use your own domain"
									: "Show the application"}
						</Link>
					</Button>
				)}
				{(isLive || hasFailed) && (
					<Button size="sm" variant="ghost" onClick={onAgain}>
						{isInside ? "Drop another version" : "Drop something else"}
					</Button>
				)}
			</div>
		</div>
	);
};

interface Props {
	/** Where the new application goes. Without it, the person may choose. */
	environmentId?: string;
	/** An application that gets new files, instead of a new one. */
	application?: Existing;
	buildPath?: string;
	/** Shown on the page of that application. */
	isInside?: boolean;
}

export const DropDeploy = ({
	environmentId,
	application,
	buildPath,
	isInside = false,
}: Props) => {
	const utils = api.useUtils();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: projects } = api.project.all.useQuery(undefined, {
		enabled: !application,
	});
	const [step, setStep] = useState<Step>({ at: "waiting" });
	const [place, setPlace] = useState("");
	const [host, setHost] = useState("");
	const folderInput = useRef<HTMLInputElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);

	const environments = (projects ?? []).flatMap(
		(project: RouterOutputs["project"]["all"][number]) =>
			project.environments.map(
				(environment: RouterOutputs["environment"]["one"]) => ({
					id: environment.environmentId as string,
					name:
						project.environments.length > 1
							? `${project.name} / ${environment.name}`
							: project.name,
					applications: environment.applications as Existing[],
				}),
			),
	);
	const mayMakeProject = !!permissions?.project.create;
	const target =
		environmentId ??
		(place || (mayMakeProject ? NEW_PROJECT : environments[0]?.id) || "");

	const update = async (dropped: Dropped, { applicationId }: Existing) => {
		const app = await utils.application.one.fetch({ applicationId });
		const { jobId } = await send<{ jobId: string | null }>(
			"application.dropDeployment",
			{ applicationId, dropBuildPath: buildPath ?? app.dropBuildPath ?? "" },
			dropped,
			(part) => setStep({ at: "sending", dropped, part }),
		);
		const domain =
			app.domains?.find(({ https }: { https: boolean }) => https) ??
			app.domains?.[0];
		setStep({
			at: "deploying",
			started: {
				applicationId,
				projectId: app.environment.projectId,
				environmentId: app.environmentId,
				name: app.name,
				url: domain
					? `${domain.https ? "https" : "http"}://${domain.host}`
					: null,
				warnings: [],
				jobId,
			},
		});
	};

	const create = async (dropped: Dropped) => {
		const started = await send<Started>(
			"application.drop",
			{
				name: dropped.name,
				environmentId: target === NEW_PROJECT ? "" : target,
				host: host.trim(),
			},
			dropped,
			(part) => setStep({ at: "sending", dropped, part }),
		);
		setStep({ at: "deploying", started });
	};

	const attempt = async (work: () => Promise<void>) => {
		try {
			await work();
		} catch (error) {
			setStep({ at: "waiting", problem: errorText(error) });
		}
	};

	const begin = (dropped: Dropped, to?: Existing) => {
		setStep({ at: "sending", dropped, part: 0 });
		return attempt(() => (to ? update(dropped, to) : create(dropped)));
	};

	/** The application that got its files the same way earlier, so that a second drop makes no double. */
	const findSame = async (name: string) => {
		const found = environments
			.filter(({ id }) => !environmentId || id === environmentId)
			.flatMap(({ applications }) => applications)
			.filter((app) => app.name.toLowerCase() === name.toLowerCase());
		for (const { applicationId } of found.slice(0, 5)) {
			const app = await utils.application.one.fetch({ applicationId });
			if (app.sourceType === "drop") return { applicationId, name: app.name };
		}
	};

	const take = (files: Upload[] | Promise<Upload[]>) => {
		setStep({ at: "reading" });
		return attempt(async () => {
			const dropped = await read(await files);
			if (application) return begin(dropped, application);
			const same = await findSame(dropped.name);
			if (same) return setStep({ at: "asking", dropped, same });
			await begin(dropped);
		});
	};
	const takeRef = useRef(take);
	takeRef.current = take;

	const canDrop = step.at === "waiting";
	const onDrop = useCallback((data: DataTransfer) => {
		// The browser empties `data` as soon as this function has ended.
		takeRef.current(droppedFiles(data, isSkipped));
	}, []);
	const isOver = useDrop(onDrop, canDrop);

	const onPicked = (event: React.ChangeEvent<HTMLInputElement>) => {
		const files = [...(event.target.files ?? [])].map((file) => ({
			file,
			name: file.webkitRelativePath || file.name,
		}));
		event.target.value = "";
		if (files.length > 0) take(files);
	};

	if (!application && permissions && !permissions.service.create) return null;

	if (step.at === "deploying") {
		return (
			<Result
				started={step.started}
				isInside={isInside}
				onAgain={() => setStep({ at: "waiting" })}
			/>
		);
	}
	if (step.at === "asking") {
		const { dropped, same } = step;
		return (
			<div className="flex flex-col gap-4">
				<div className="flex flex-col gap-0.5">
					<p className="font-medium">{same.name} exists already</p>
					<p className="text-sm text-muted-foreground">
						Put the new files there, or make a second application?
					</p>
				</div>
				<div className="flex flex-wrap gap-2">
					<Button size="sm" onClick={() => begin(dropped, same)}>
						Update {same.name}
					</Button>
					<Button size="sm" variant="outline" onClick={() => begin(dropped)}>
						Make a new one
					</Button>
					<Button
						size="sm"
						variant="ghost"
						onClick={() => setStep({ at: "waiting" })}
					>
						Cancel
					</Button>
				</div>
			</div>
		);
	}
	if (step.at === "sending" || step.at === "reading") {
		const part = step.at === "sending" ? Math.floor(step.part * 100) : 0;
		return (
			<div className="flex flex-col gap-3" aria-live="polite">
				<p className="flex items-center gap-2 text-sm">
					<Loader2 className="size-4 animate-spin text-muted-foreground" />
					{step.at === "reading"
						? "Reading the files"
						: part < 100
							? `Uploading ${step.dropped.name}, ${formatSize(step.dropped.size)}: ${part}%`
							: `Preparing ${step.dropped.name}`}
				</p>
				<Progress value={part} className="h-1.5" />
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-4">
			<div
				className={cn(
					"flex flex-col items-center gap-4 rounded-xl border border-dashed px-4 py-8 text-center transition-colors",
					isInside && "py-5 sm:flex-row sm:text-left",
					isOver && "border-primary bg-primary/5",
				)}
			>
				<FolderUp
					className="size-7 shrink-0 text-muted-foreground"
					aria-hidden
				/>
				<div
					className={cn("flex max-w-md flex-col gap-1", isInside && "sm:flex-1")}
				>
					<p className="font-medium">
						{isOver
							? "Let go to deploy"
							: application
								? "Drop the new version here"
								: "Drop a folder or a zip file here"}
					</p>
					<p className="text-sm text-balance text-muted-foreground">
						{isInside
							? "A folder or a zip file. The address and the settings stay as they are."
							: "A finished site such as dist, or a whole project. OpenDeploy finds out what it is, builds it and puts it online."}
					</p>
				</div>
				<div className="flex shrink-0 flex-wrap justify-center gap-2">
					<Button
						type="button"
						size="sm"
						onClick={() => folderInput.current?.click()}
					>
						Choose a folder
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={() => fileInput.current?.click()}
					>
						Choose a file
					</Button>
				</div>
				<input
					ref={folderInput}
					type="file"
					className="hidden"
					aria-label="Folder to deploy"
					onChange={onPicked}
					{...{ webkitdirectory: "" }}
				/>
				<input
					ref={fileInput}
					type="file"
					accept=".zip,.html,.htm"
					className="hidden"
					aria-label="File to deploy"
					onChange={onPicked}
				/>
			</div>
			{step.problem && (
				<p role="alert" className="text-sm whitespace-pre-line text-destructive">
					{step.problem}
				</p>
			)}
			{!application && (
				<div className="grid gap-4 sm:grid-cols-2">
					{!environmentId && (
						<div className="flex min-w-0 flex-col gap-2">
							<Label htmlFor="drop-project">Project</Label>
							<Select value={target} onValueChange={setPlace}>
								<SelectTrigger id="drop-project" className="w-full">
									<SelectValue placeholder="Choose a project" />
								</SelectTrigger>
								<SelectContent>
									{mayMakeProject && (
										<SelectItem value={NEW_PROJECT}>A new project</SelectItem>
									)}
									{environments.map(({ id, name }) => (
										<SelectItem key={id} value={id}>
											{name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					)}
					<div className="flex min-w-0 flex-col gap-2">
						<Label htmlFor="drop-host">Your own domain (optional)</Label>
						<Input
							id="drop-host"
							placeholder="shop.example.com"
							autoCapitalize="off"
							value={host}
							onChange={(e) => setHost(e.target.value)}
						/>
						<p className="text-xs text-muted-foreground">
							{host.trim()
								? "Point it to the server first. It gets an https certificate."
								: "Left empty, it gets a free address."}
						</p>
					</div>
				</div>
			)}
		</div>
	);
};

export const DropDialog = ({
	environmentId,
	trigger,
	defaultOpen = false,
}: {
	environmentId: string;
	projectName?: string;
	trigger?: React.ReactNode;
	defaultOpen?: boolean;
}) => {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			{trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Drop files</DialogTitle>
					<DialogDescription>
						Puts a folder from your computer online, without any settings.
					</DialogDescription>
				</DialogHeader>
				<DropDeploy environmentId={environmentId} />
			</DialogContent>
		</Dialog>
	);
};

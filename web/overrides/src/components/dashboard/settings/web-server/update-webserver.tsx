import { Check, HardDriveDownload, TriangleAlert } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { GlassOrb } from "~/components/shared/glass-button";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

type Phase = "ask" | "download" | "install" | "restart" | "ready" | "failed";

const WORDS = {
	download: "Downloading",
	install: "Installing",
	restart: "Starting again",
	ready: "Ready",
};

const PLACES = { install: 0.84, restart: 0.93, ready: 1 };
const DOWNLOAD_SHARE = 0.78;
const LONGEST_WAIT = 90_000;

const megabytes = (bytes: number) => Math.round(bytes / 1024 ** 2);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const reason = (error: unknown) =>
	error instanceof Error && error.message
		? error.message
		: "The server gave no reason. Try again.";

/** The log of a command that failed ends with a line that only points to the lines above it. */
const cause = (log: unknown) =>
	String(log ?? "")
		.split("\n")
		.filter((line) => line.trim() && !line.includes("lines above say why"))
		.pop()
		?.replace(/^Failed: /, "");

const Lane = ({ place, ready }: { place: number; ready: boolean }) => (
	<div
		className={cn("glass-lane", ready && "is-ready")}
		role="progressbar"
		aria-label="Progress of the update"
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={Math.round(place * 100)}
		style={{ "--place": place } as CSSProperties}
	>
		<span className="glass-lane-trail" />
		<span className="glass-lane-runner">
			<GlassOrb />
		</span>
	</div>
);

export const UpdateWebServer = ({
	buttonClassName,
	latestVersion,
}: {
	buttonClassName?: string;
	latestVersion?: string;
}) => {
	const [open, setOpen] = useState(false);
	const [phase, setPhase] = useState<Phase>("ask");
	const [loaded, setLoaded] = useState({ done: 0, total: 0 });
	const [problem, setProblem] = useState("");
	const gone = useRef(false);

	const utils = api.useUtils();
	const { data: installed } = api.settings.getDokployVersion.useQuery();
	const { mutateAsync: install } = api.settings.updateServer.useMutation();
	const { data: health } = api.settings.checkInfrastructureHealth.useQuery(
		undefined,
		{ enabled: open && phase === "ask" },
	);

	useEffect(() => {
		gone.current = false;
		return () => {
			gone.current = true;
		};
	}, []);

	const fail = (error: unknown) => {
		setProblem(reason(error));
		setPhase("failed");
	};

	// The program from before still answers while the new one is installed, so only another version
	// number says that the update is there.
	const arrival = async (jobId?: string | null) => {
		const end = Date.now() + LONGEST_WAIT;
		while (!gone.current && Date.now() < end) {
			await pause(300);
			const [version, job] = await Promise.all([
				utils.settings.getDokployVersion
					.fetch(undefined, { staleTime: 0, retry: false })
					.catch(() => null),
				jobId
					? fetch(`/api/jobs/${jobId}`)
							.then((answer) => (answer.ok ? answer.json() : null))
							.catch(() => null)
					: null,
			]);
			if (version && version !== installed) return;
			if (job?.status === "done" || !version) setPhase("restart");
			else if (job && job.status !== "running") {
				throw new Error(cause(job.outputTail));
			}
		}
		throw new Error(
			"OpenDeploy did not come back with the new version. To read why, run journalctl -u opendeploy on the server.",
		);
	};

	const replace = async () => {
		try {
			setPhase("install");
			const started = (await install()) as unknown as { jobId?: string | null };
			await arrival(started?.jobId);
			if (gone.current) return;
			setPhase("ready");
			await pause(700);
			window.location.reload();
		} catch (error) {
			fail(error);
		}
	};

	api.settings.pullUpdateImage.useSubscription(undefined, {
		enabled: phase === "download",
		onData(event) {
			if (event.type === "progress") {
				setLoaded({
					done: event.progress.downloadedBytes,
					total: event.progress.totalBytes,
				});
			} else if (event.type === "error") fail(new Error(event.message));
			else void replace();
		},
		onError: fail,
	});

	const start = () => {
		setLoaded({ done: 0, total: 0 });
		setPhase("download");
	};

	const close = () => {
		setOpen(false);
		setPhase("ask");
	};

	const asking = phase === "ask" || phase === "failed";
	const sick = [
		{ name: "PostgreSQL", state: health?.postgres },
		{ name: "Traefik", state: health?.traefik },
	].filter(({ state }) => state?.status === "unhealthy");
	const next = latestVersion ? ` to ${latestVersion}` : "";
	const place =
		phase === "download"
			? (loaded.total && loaded.done / loaded.total) * DOWNLOAD_SHARE
			: asking
				? 0
				: PLACES[phase];

	return (
		<AlertDialog
			open={open}
			onOpenChange={(wanted) => {
				if (wanted) setOpen(true);
				else if (asking) close();
			}}
		>
			<AlertDialogTrigger asChild>
				<Button className={buttonClassName}>
					<HardDriveDownload className="size-4" />
					{latestVersion ? `Update to ${latestVersion}` : "Update Server"}
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{phase === "ask" && `Update OpenDeploy${next}?`}
						{phase === "failed" && "The update stopped"}
						{!asking && `Updating${next}`}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{phase === "ask" &&
							"Your apps and databases keep running. Only this panel is away for a moment while it starts again."}
						{phase === "failed" && problem}
						{!asking &&
							"Keep this tab open. It opens the new version by itself."}
					</AlertDialogDescription>
				</AlertDialogHeader>

				{phase === "ask" &&
					sick.map(({ name, state }) => (
						<p
							key={name}
							className="flex items-start gap-2.5 rounded-lg bg-yellow-600/10 p-3 text-sm text-yellow-700 dark:text-yellow-500"
						>
							<TriangleAlert className="mt-0.5 size-4 shrink-0" />
							{name} does not work right now
							{state?.message ? `: ${state.message}` : "."} You can still
							update.
						</p>
					))}

				{!asking && (
					<div className="flex flex-col gap-3">
						<Lane place={place} ready={phase === "ready"} />
						<div className="flex items-center justify-between gap-3 px-1 text-sm">
							<span
								className="flex items-center gap-1.5 font-medium"
								aria-live="polite"
							>
								{phase === "ready" && <Check className="size-4" />}
								{WORDS[phase]}
							</span>
							{phase === "download" && loaded.total > 0 && (
								<span className="tabular-nums text-muted-foreground">
									{megabytes(loaded.done)} of {megabytes(loaded.total)} MB
								</span>
							)}
						</div>
					</div>
				)}

				{asking && (
					<AlertDialogFooter>
						<Button variant="secondary" onClick={close}>
							{phase === "ask" ? "Cancel" : "Close"}
						</Button>
						<Button onClick={start}>
							{phase === "ask" ? "Update" : "Try again"}
						</Button>
					</AlertDialogFooter>
				)}
			</AlertDialogContent>
		</AlertDialog>
	);
};

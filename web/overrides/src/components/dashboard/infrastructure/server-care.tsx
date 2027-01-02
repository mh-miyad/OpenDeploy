import { formatDistanceToNowStrict } from "date-fns";
import {
	CircleCheck,
	CircleHelp,
	HardDrive,
	Layers,
	Loader2,
	type LucideIcon,
	MemoryStick,
	PackageCheck,
	RotateCw,
	TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ShowDeployment } from "~/components/dashboard/application/deployments/show-deployment";
import { formatBytes } from "~/components/dashboard/monitoring/server/metric-chart";
import { DialogAction } from "~/components/shared/dialog-action";
import { GlassButton } from "~/components/shared/glass-button";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { startServerTour, wasServerTourSeen } from "./server-tour";

const GB = 1024 ** 3;
const MINUTE = 60_000;

interface Status {
	changeable: boolean;
	boot?: string;
	startedAt?: number;
	restartNeeded: boolean;
	updates: {
		supported: boolean;
		count: number;
		security: number;
		names: string[];
		docker: boolean;
		checkedAt?: number;
	};
	memory: { total: number; used: number; copies: number };
	swap: { total: number; used: number; own: number; advised?: number };
	disk: { total: number; used: number; cleanable: number };
}

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count} ${count === 1 ? one : many}`;

const since = (time: number) => formatDistanceToNowStrict(time);

interface StepProps {
	name: string;
	icon: LucideIcon;
	title: string;
	isDue: boolean;
	children: ReactNode;
	action: ReactNode;
}

const Step = ({
	name,
	icon: Icon,
	title,
	isDue,
	children,
	action,
}: StepProps) => (
	<li
		data-tour={name}
		className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-4 sm:p-5"
	>
		<div className="flex min-w-0 flex-1 gap-4">
			<span
				className={cn(
					"flex size-10 flex-none items-center justify-center rounded-lg",
					isDue
						? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
						: "bg-muted text-muted-foreground",
				)}
			>
				<Icon className="size-5" aria-hidden />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<h3 className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
					{title}
					{isDue && (
						<span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-200">
							Recommended
						</span>
					)}
				</h3>
				<div className="flex max-w-[65ch] flex-col gap-1 text-sm text-pretty text-muted-foreground">
					{children}
				</div>
			</div>
		</div>
		<div className="flex flex-none flex-wrap items-center gap-2 pl-14 sm:pl-0">
			{action}
		</div>
	</li>
);

interface EverythingProps {
	open: boolean;
	status: Status;
	onOpenChange: (open: boolean) => void;
	onStart: (restart: boolean) => void;
}

const EverythingDialog = ({
	open,
	status,
	onOpenChange,
	onStart,
}: EverythingProps) => {
	const [restart, setRestart] = useState(false);
	const parts = [
		"Installs the updates of the system",
		"Cleans up the disk",
		status.swap.advised && `Adds ${status.swap.advised} GB of extra memory`,
		"Frees memory",
	].filter(Boolean);
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Look after this server now?</AlertDialogTitle>
					<AlertDialogDescription asChild>
						<div className="flex flex-col gap-3 text-left">
							<ul className="list-disc space-y-1 pl-5">
								{parts.map((part) => (
									<li key={String(part)}>{part}</li>
								))}
							</ul>
							<p>
								It takes a few minutes. Your websites keep running, and your
								databases and files are not touched.
							</p>
						</div>
					</AlertDialogDescription>
				</AlertDialogHeader>
				<label
					htmlFor="care-restart"
					className="flex items-center gap-3 rounded-lg border p-3 text-left text-sm"
				>
					<span className="flex-1">
						<span className="block font-medium">
							Restart at the end if an update needs it
						</span>
						<span className="text-muted-foreground">
							Websites are offline for one or two minutes then.
						</span>
					</span>
					<Switch
						id="care-restart"
						checked={restart}
						onCheckedChange={setRestart}
					/>
				</label>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction onClick={() => onStart(restart)}>
						Start
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

const Notice = ({ children }: { children: ReactNode }) => (
	<div
		role="status"
		className="sticky top-0 z-10 flex items-center gap-3 rounded-xl border bg-card p-4 text-sm"
	>
		<Loader2 className="size-4 flex-none animate-spin motion-reduce:animate-none" />
		<p>{children}</p>
	</div>
);

export const ServerCare = ({ serverId }: { serverId?: string }) => {
	const [jobId, setJobId] = useState<string>();
	const [isAsking, setIsAsking] = useState(false);
	const [chosen, setChosen] = useState<string>();
	const [restartedAt, setRestartedAt] = useState<number>();
	const watchUntil = useRef(0);
	const mayRestart = useRef(false);
	const lastBoot = useRef<string>(undefined);

	const query = api.serverCare.status.useQuery(
		{ serverId },
		{
			retry: false,
			refetchOnWindowFocus: false,
			refetchInterval: ({ state }: { state: { status: string } }) =>
				state.status === "error" || Date.now() < watchUntil.current
					? 4000
					: false,
		},
	);
	const status = query.data as Status | undefined;
	const boot = status?.boot;

	useEffect(() => {
		if (!boot) return;
		if (lastBoot.current && lastBoot.current !== boot) {
			toast.success("The server has restarted and is back");
			watchUntil.current = 0;
			setRestartedAt(undefined);
		}
		lastBoot.current = boot;
	}, [boot]);

	const isReady = !!status;
	useEffect(() => {
		if (!isReady || wasServerTourSeen()) return;
		// The window of the page is still opening, and a mark around a moving part would be off.
		const timer = setTimeout(startServerTour, 600);
		return () => clearTimeout(timer);
	}, [isReady]);

	const options = {
		onSuccess: ({ jobId }: { jobId?: string }) => setJobId(jobId),
		onError: (error: { message: string }) =>
			toast.error("This could not start", { description: error.message }),
	};
	const update = api.serverCare.update.useMutation(options);
	const updateDocker = api.serverCare.updateDocker.useMutation(options);
	const clean = api.serverCare.clean.useMutation(options);
	const freeMemory = api.serverCare.freeMemory.useMutation(options);
	const swap = api.serverCare.swap.useMutation(options);
	const everything = api.serverCare.everything.useMutation(options);
	const restart = api.serverCare.restart.useMutation({
		onSuccess: () => {
			watchUntil.current = Date.now() + 10 * MINUTE;
			setRestartedAt(Date.now());
			query.refetch();
		},
		onError: (error: { message: string }) =>
			toast.error("The server could not be restarted", {
				description: error.message,
			}),
	});

	if (!status) {
		return query.error ? (
			<div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-5 text-sm">
				<p>{query.error.message}</p>
				<Button variant="outline" onClick={() => query.refetch()}>
					Try again
				</Button>
			</div>
		) : (
			<div className="flex items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
				Looking at the server <Loader2 className="size-4 animate-spin" />
			</div>
		);
	}

	const { updates, memory, disk } = status;
	const ownSwap = Math.round(status.swap.own / GB);
	const size = chosen ?? String(status.swap.advised ?? (ownSwap || 2));
	const isRestarting = restartedAt !== undefined;
	const isBusy =
		isRestarting ||
		!status.changeable ||
		[update, updateDocker, clean, freeMemory, swap, everything, restart].some(
			(mutation) => mutation.isPending,
		);
	const due = {
		updates: updates.count > 0,
		restart: status.restartNeeded,
		swap: !!status.swap.advised,
		memory: memory.used / memory.total > 0.9,
		disk: disk.used / disk.total > 0.8 || disk.cleanable > 5 * GB,
	};
	const dueCount = Object.values(due).filter(Boolean).length;

	return (
		<div className="flex flex-col gap-4">
			{isRestarting ? (
				<Notice>
					{Date.now() - restartedAt > 5 * MINUTE
						? "The restart takes longer than usual. Look at the server on the page of your provider."
						: "The server restarts. This takes one or two minutes, and this page goes on by itself."}
				</Notice>
			) : (
				query.isError && (
					<Notice>
						The server does not answer right now. It may be restarting. This
						page tries again by itself.
					</Notice>
				)
			)}

			<section
				data-tour="overview"
				className="flex flex-col gap-4 rounded-xl border bg-card p-5 sm:flex-row sm:items-center"
			>
				<div className="flex min-w-0 flex-1 items-start gap-3">
					{dueCount ? (
						<TriangleAlert className="mt-0.5 size-5 flex-none text-amber-600 dark:text-amber-400" />
					) : (
						<CircleCheck className="mt-0.5 size-5 flex-none text-emerald-600 dark:text-emerald-400" />
					)}
					<div className="space-y-1">
						<h2 className="text-base font-semibold">
							{dueCount
								? `${plural(dueCount, "thing")} to do on this server`
								: "This server is in good shape"}
						</h2>
						<p className="text-sm text-muted-foreground">
							{status.changeable
								? "Do everything with one button, or go through the steps below one by one."
								: "This server is only being watched. Allow changes in its settings to look after it here."}
						</p>
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Button variant="ghost" onClick={startServerTour}>
						<CircleHelp className="size-4" />
						Show me how
					</Button>
					<GlassButton
						data-tour="everything"
						disabled={isBusy}
						onClick={() => setIsAsking(true)}
					>
						Do everything for me
					</GlassButton>
				</div>
			</section>

			<ol className="divide-y rounded-xl border bg-card">
				<Step
					name="updates"
					icon={PackageCheck}
					title="Updates"
					isDue={due.updates}
					action={
						<>
							{updates.docker && (
								<DialogAction
									title="Update Docker?"
									description="Every container on this server stops and starts again, so websites are offline for about a minute."
									onClick={() => updateDocker.mutate({ serverId })}
								>
									<Button variant="outline" disabled={isBusy}>
										Update Docker
									</Button>
								</DialogAction>
							)}
							<DialogAction
								title="Install updates?"
								description="This takes a few minutes. Your websites keep running. Docker itself is left out, because an update of it restarts every service."
								onClick={() => update.mutate({ serverId })}
							>
								<Button
									variant={due.updates ? "default" : "outline"}
									isLoading={update.isPending}
									disabled={isBusy || !updates.supported}
								>
									{due.updates ? "Install updates" : "Check again"}
								</Button>
							</DialogAction>
						</>
					}
				>
					<p>
						{!updates.supported
							? "OpenDeploy does not know how to update this system."
							: due.updates
								? `${plural(updates.count, "update is", "updates are")} waiting${updates.security ? `, and ${updates.security} of them ${updates.security === 1 ? "closes a security hole" : "close security holes"}` : ""}.`
								: "The system is up to date."}{" "}
						{updates.checkedAt && `Last checked ${since(updates.checkedAt)} ago.`}
					</p>
					{due.updates && (
						<details>
							<summary className="w-fit cursor-pointer rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
								What is updated
							</summary>
							<p className="mt-1 max-h-40 overflow-y-auto text-xs break-words">
								{updates.names.join(", ")}
							</p>
						</details>
					)}
					{updates.docker && (
						<p>A new version of Docker is there too. It has its own button.</p>
					)}
				</Step>

				<Step
					name="restart"
					icon={RotateCw}
					title="Restart"
					isDue={due.restart}
					action={
						<DialogAction
							title="Restart this server?"
							description={`Websites and apps${serverId ? "" : ", and this page too,"} are offline for one or two minutes. They start again by themselves.`}
							type="destructive"
							onClick={() => restart.mutate({ serverId })}
						>
							<Button
								variant={due.restart ? "default" : "outline"}
								isLoading={restart.isPending || isRestarting}
								disabled={isBusy}
							>
								Restart
							</Button>
						</DialogAction>
					}
				>
					<p>
						{due.restart
							? "Some installed updates only work after a restart."
							: "No restart is needed."}{" "}
						{status.startedAt &&
							`The server has been running for ${since(status.startedAt)}.`}
					</p>
				</Step>

				<Step
					name="swap"
					icon={Layers}
					title="Extra memory"
					isDue={due.swap}
					action={
						<>
							<Select value={size} onValueChange={setChosen} disabled={isBusy}>
								<SelectTrigger
									aria-label="Size of the extra memory"
									className="w-24"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{[1, 2, 4, 8, 16].map((option) => (
										<SelectItem key={option} value={String(option)}>
											{option} GB
										</SelectItem>
									))}
									{ownSwap > 0 && <SelectItem value="0">None</SelectItem>}
								</SelectContent>
							</Select>
							<DialogAction
								title={
									size === "0"
										? "Remove the extra memory?"
										: `Use ${size} GB of the disk as extra memory?`
								}
								description={
									size === "0"
										? "When the memory runs out after that, Linux stops apps to get some back."
										: "Nothing has to restart, and you can change the size at any time."
								}
								onClick={() =>
									swap.mutate({ serverId, size: Number(size) })
								}
							>
								<Button
									variant={due.swap ? "default" : "outline"}
									isLoading={swap.isPending}
									disabled={
										isBusy || (ownSwap > 0 && Number(size) === ownSwap)
									}
								>
									{ownSwap ? "Change" : "Add"}
								</Button>
							</DialogAction>
						</>
					}
				>
					<p>
						{status.swap.total
							? `${formatBytes(status.swap.total)} of the disk help out when the memory is full. ${formatBytes(status.swap.used)} are in use.`
							: "This server has none. When the memory is full, Linux stops apps without a warning. A part of the disk, called swap, prevents that."}
					</p>
				</Step>

				<Step
					name="memory"
					icon={MemoryStick}
					title="Memory"
					isDue={due.memory}
					action={
						<DialogAction
							title="Free memory?"
							description="Linux forgets the copies of files it keeps in memory. Nothing is lost, and pages can be a little slower for a moment."
							onClick={() => freeMemory.mutate({ serverId })}
						>
							<Button
								variant="outline"
								isLoading={freeMemory.isPending}
								disabled={isBusy}
							>
								Free memory
							</Button>
						</DialogAction>
					}
				>
					<p>
						{formatBytes(memory.used)} of {formatBytes(memory.total)} are in
						use. Another {formatBytes(memory.copies)} hold copies of files that
						make the server faster. Linux gives those back by itself when an app
						needs the space.
					</p>
				</Step>

				<Step
					name="disk"
					icon={HardDrive}
					title="Disk space"
					isDue={due.disk}
					action={
						<DialogAction
							title="Clean up the disk?"
							description="This removes files of installed updates, old system logs, leftovers of earlier deployments and the build cache. Your websites, databases and files are not touched. The next deployment takes a little longer."
							onClick={() => clean.mutate({ serverId })}
						>
							<Button
								variant={due.disk ? "default" : "outline"}
								isLoading={clean.isPending}
								disabled={isBusy}
							>
								Clean up
							</Button>
						</DialogAction>
					}
				>
					<p>
						{formatBytes(disk.used)} of {formatBytes(disk.total)} are in use.{" "}
						{disk.cleanable > 0 &&
							`About ${formatBytes(disk.cleanable)} can be freed without losing anything.`}
					</p>
				</Step>
			</ol>

			<EverythingDialog
				open={isAsking}
				status={status}
				onOpenChange={setIsAsking}
				onStart={(withRestart) => {
					mayRestart.current = withRestart;
					everything.mutate({ serverId, restart: withRestart });
				}}
			/>
			<ShowDeployment
				open={!!jobId}
				logPath={jobId ? `job:${jobId}` : null}
				onClose={() => {
					setJobId(undefined);
					if (mayRestart.current) watchUntil.current = Date.now() + 2 * MINUTE;
					mayRestart.current = false;
					query.refetch();
				}}
			/>
		</div>
	);
};

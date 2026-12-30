import { formatDistanceToNow } from "date-fns";
import { CalendarClock, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShowDeployment } from "~/components/dashboard/application/deployments/show-deployment";
import { DialogAction } from "~/components/shared/dialog-action";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";
import { errorText, type Location, type Place } from "./types";

const TIMES = [
	["0 * * * *", "Every hour"],
	["0 */6 * * *", "Every 6 hours"],
	["0 3 * * *", "Every day at 03:00"],
	["0 3 * * 0", "Every Sunday at 03:00"],
	["0 3 1 * *", "On the first day of the month"],
	["custom", "Other (cron)"],
] as const;

interface Backup {
	id: string;
	path: string;
	cron: string;
	keep: number;
	server: string;
	bucket: string;
	last?: { status: string; at: string; jobId: string } | null;
}

interface Props {
	/** The folder to add, or none to only show the list. */
	folder: Location | null;
	open: boolean;
	buckets: Place[];
	onClose: () => void;
}

export const BackupDialog = ({ folder, open, buckets, onClose }: Props) => {
	const { data, refetch } = api.files.backups.useQuery(undefined, {
		enabled: open,
	});
	const [bucket, setBucket] = useState("");
	const [time, setTime] = useState<string>("0 3 * * *");
	const [cron, setCron] = useState("0 3 * * *");
	const [keep, setKeep] = useState("7");
	const [logOf, setLogOf] = useState<string>();
	const save = api.files.saveBackup.useMutation();
	const run = api.files.runBackup.useMutation();
	const remove = api.files.removeBackup.useMutation();
	const list = (data ?? []) as Backup[];
	const chosen = bucket || buckets[0]?.id || "";

	const attempt = async (work: () => Promise<unknown>, done: string) => {
		try {
			await work();
			toast.success(done);
		} catch (error) {
			toast.error(errorText(error));
		}
		refetch();
	};

	const add = () =>
		attempt(
			() =>
				save.mutateAsync({
					...folder,
					destinationId: chosen.replace("bucket:", ""),
					cron: time === "custom" ? cron : time,
					keep: Number(keep),
				}),
			"Backup added",
		);

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>
						{folder ? "Back up automatically" : "Folder backups"}
					</DialogTitle>
					<DialogDescription>
						{folder ? (
							<span className="font-mono text-xs">{folder.path}</span>
						) : (
							"Folders that are saved to a bucket on a timetable. Times are in UTC."
						)}
					</DialogDescription>
				</DialogHeader>
				{folder &&
					(buckets.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							Add an S3 bucket under Settings, S3 Destinations first.
						</p>
					) : (
						<div className="grid gap-4 sm:grid-cols-3">
							<div className="grid gap-2">
								<Label>Bucket</Label>
								<Select value={chosen} onValueChange={setBucket}>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{buckets.map(({ id, name }) => (
											<SelectItem key={id} value={id}>
												{name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
							<div className="grid gap-2">
								<Label>When (UTC)</Label>
								<Select value={time} onValueChange={setTime}>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{TIMES.map(([value, label]) => (
											<SelectItem key={value} value={value}>
												{label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
							<div className="grid gap-2">
								<Label htmlFor="backup-keep">Keep the newest</Label>
								<Input
									id="backup-keep"
									type="number"
									min={1}
									max={1000}
									value={keep}
									onChange={(event) => setKeep(event.target.value)}
								/>
							</div>
							{time === "custom" && (
								<div className="grid gap-2 sm:col-span-3">
									<Label htmlFor="backup-cron">Cron expression</Label>
									<Input
										id="backup-cron"
										className="font-mono"
										value={cron}
										onChange={(event) => setCron(event.target.value)}
									/>
								</div>
							)}
						</div>
					))}
				{list.length > 0 && (
					<ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
						{list.map((backup) => (
							<li key={backup.id} className="flex items-center gap-3 p-3">
								<CalendarClock className="size-4 shrink-0 text-muted-foreground" />
								<div className="min-w-0 flex-1">
									<p className="truncate font-mono text-xs">{backup.path}</p>
									<p className="truncate text-xs text-muted-foreground">
										{backup.server} → {backup.bucket}, {backup.cron}, newest{" "}
										{backup.keep}
									</p>
								</div>
								{backup.last && (
									<button
										type="button"
										onClick={() => setLogOf(backup.last?.jobId)}
									>
										<Badge
											variant={
												backup.last.status === "error"
													? "destructive"
													: "secondary"
											}
										>
											{backup.last.status === "running"
												? "running"
												: formatDistanceToNow(new Date(backup.last.at), {
														addSuffix: true,
													})}
										</Badge>
									</button>
								)}
								<Button
									size="icon"
									variant="ghost"
									className="size-8"
									aria-label="Back up now"
									onClick={() =>
										attempt(
											() => run.mutateAsync({ id: backup.id }),
											"Backup started",
										)
									}
								>
									<Play className="size-4" />
								</Button>
								<DialogAction
									title="Stop this backup?"
									description="Files that are already in the bucket are kept."
									type="destructive"
									onClick={() =>
										attempt(
											() => remove.mutateAsync({ id: backup.id }),
											"Backup removed",
										)
									}
								>
									<Button
										size="icon"
										variant="ghost"
										className="size-8"
										aria-label="Remove backup"
									>
										<Trash2 className="size-4 text-destructive" />
									</Button>
								</DialogAction>
							</li>
						))}
					</ul>
				)}
				{!folder && list.length === 0 && (
					<p className="text-sm text-muted-foreground">
						No folder is backed up yet. Right-click a folder and choose Back up
						automatically.
					</p>
				)}
				{folder && buckets.length > 0 && (
					<DialogFooter>
						<Button onClick={add} isLoading={save.isPending}>
							Add backup
						</Button>
					</DialogFooter>
				)}
				<ShowDeployment
					open={!!logOf}
					logPath={logOf ? `job:${logOf}` : null}
					onClose={() => setLogOf(undefined)}
				/>
			</DialogContent>
		</Dialog>
	);
};

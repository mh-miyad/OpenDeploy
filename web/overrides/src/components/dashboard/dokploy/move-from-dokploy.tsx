import { ArrowRightLeft, Building2, PackageCheck, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShowDeployment } from "~/components/dashboard/application/deployments/show-deployment";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { api } from "~/utils/api";

const HIDDEN_KEY = "dokploy-move-hidden";
// A product name that the build must not replace with ours.
const NAME = ["Dok", "ploy"].join("");

interface Status {
	found: boolean;
	running?: boolean;
	version?: string;
	projects?: number;
	applications?: number;
	compose?: number;
	databases?: number;
	users?: number;
	organization?: { id: string; name: string } | null;
}

const failed = (title: string) => (error: { message: string }) =>
	toast.error(title, { description: error.message });

interface Props {
	/** On the settings page the card stays, on other pages it can be put away. */
	permanent?: boolean;
}

export const MoveFromDokploy = ({ permanent = false }: Props) => {
	const [hidden, setHidden] = useState(
		() => !permanent && localStorage.getItem(HIDDEN_KEY) === "yes",
	);
	const [jobId, setJobId] = useState<string>();
	const status = api.dokploy.status.useQuery(undefined, {
		enabled: !hidden,
		staleTime: 60_000,
	});
	const data = status.data as Status | undefined;
	const refresh = () => status.refetch();
	const move = api.dokploy.takeOver.useMutation({
		onSuccess: (result: { jobId: string }) => setJobId(result.jobId),
		onError: failed("The move could not start"),
	});
	const start = api.dokploy.start.useMutation({
		onSuccess: () => {
			toast.success(`${NAME} starts again`);
			refresh();
		},
		onError: failed(`${NAME} could not be started`),
	});
	const remove = api.dokploy.remove.useMutation({
		onSuccess: () => {
			toast.success(`${NAME} was removed`);
			refresh();
		},
		onError: failed(`${NAME} could not be removed`),
	});

	if (hidden || !data?.found) return null;
	const { organization, running } = data;
	const moved = !!organization && !running;
	if (moved && !permanent && !jobId) return null;

	const contents = [
		[data.projects, "project"],
		[data.applications, "application"],
		[data.compose, "Compose service"],
		[data.databases, "database"],
		[data.users, "account"],
	]
		.filter(([count]) => count)
		.map(([count, name]) => `${count} ${name}${count === 1 ? "" : "s"}`)
		.join(", ");

	const openOrganization = async (id = organization?.id) => {
		if (!id) return;
		const { error } = await authClient.organization.setActive({
			organizationId: id,
		});
		if (error) {
			toast.error(error.message ?? "The organization could not be opened");
			return;
		}
		window.location.assign("/projects");
	};

	return (
		<div className="mb-4 flex w-full flex-col gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center">
			<div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
				{moved ? (
					<PackageCheck className="size-5 text-muted-foreground" />
				) : (
					<ArrowRightLeft className="size-5 text-muted-foreground" />
				)}
			</div>
			<div className="min-w-0 flex-1 space-y-1">
				<p className="text-sm font-medium">
					{moved
						? `Everything from ${NAME} is here`
						: `${NAME} ${data.version ?? ""} runs on this server too`}
				</p>
				<p className="text-sm text-muted-foreground">
					{moved
						? `It is in the organization "${organization.name}". ${NAME} is turned off, and its data is kept.`
						: `Both can stay. Or move ${contents || "everything"} here. Applications and databases keep running meanwhile.`}
				</p>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				{moved ? (
					<>
						<Button size="sm" onClick={() => openOrganization()}>
							<Building2 className="size-4" />
							Open it
						</Button>
						<DialogAction
							title={`Start ${NAME} again?`}
							description="Both then manage the same services. Changes made in one do not show up in the other."
							onClick={async () => {
								await start.mutateAsync(undefined).catch(() => {});
							}}
						>
							<Button size="sm" variant="outline" isLoading={start.isPending}>
								Go back
							</Button>
						</DialogAction>
						<DialogAction
							title={`Remove ${NAME}?`}
							description={`This frees the memory of its three containers. Your services are not touched. The database of ${NAME} stays in the Docker volume dokploy-postgres.`}
							type="destructive"
							onClick={async () => {
								await remove.mutateAsync(undefined).catch(() => {});
							}}
						>
							<Button size="sm" variant="ghost" isLoading={remove.isPending}>
								Remove
							</Button>
						</DialogAction>
					</>
				) : (
					<>
						<DialogAction
							title={`Move everything from ${NAME}?`}
							description={`Projects, services, domains, backups, Git connections and accounts move here. ${NAME} is turned off afterwards, because only one of them may manage a service. You can go back at any time.`}
							type="default"
							onClick={async () => {
								await move.mutateAsync(undefined).catch(() => {});
							}}
						>
							<Button size="sm" isLoading={move.isPending}>
								Move everything here
							</Button>
						</DialogAction>
						{!permanent && (
							<Button
								size="icon"
								variant="ghost"
								className="size-8"
								aria-label="Hide"
								onClick={() => {
									localStorage.setItem(HIDDEN_KEY, "yes");
									setHidden(true);
								}}
							>
								<X className="size-4" />
							</Button>
						)}
					</>
				)}
			</div>
			<ShowDeployment
				open={!!jobId}
				logPath={jobId ? `job:${jobId}` : null}
				onClose={async () => {
					const after = (await refresh()).data as Status | undefined;
					if (after?.organization && !after.running) {
						await openOrganization(after.organization.id);
					} else {
						setJobId(undefined);
					}
				}}
			/>
		</div>
	);
};

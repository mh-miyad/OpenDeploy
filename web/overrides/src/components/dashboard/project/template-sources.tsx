import {
	Globe,
	LayoutTemplate,
	Library,
	Loader2,
	Plus,
	RefreshCw,
	Trash2,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import {
	BitbucketIcon,
	GitIcon,
	GithubIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

export const CATALOG = "catalog";

interface Source {
	sourceId: string;
	name: string;
	url: string;
	kind: "site" | "repository";
	branch: string;
	folder: string;
	templates: number;
	error?: string;
}

const iconOf = ({ kind, url }: Source) => {
	if (kind === "site") return Globe;
	if (url.includes("github.com")) return GithubIcon;
	if (url.includes("gitlab")) return GitlabIcon;
	if (url.includes("bitbucket.org")) return BitbucketIcon;
	return GitIcon;
};

export const useTemplateSources = (enabled: boolean): Source[] => {
	const { data } = api.compose.templateSources.useQuery(undefined, { enabled });
	return data ?? [];
};

interface PictureProps {
	src: string;
	className?: string;
}

/** Templates from a repository often have no logo, and many logos are black. */
export const TemplatePicture = ({ src, className }: PictureProps) => {
	const [broken, setBroken] = useState<string>();
	if (!src || broken === src) {
		return <LayoutTemplate className={cn("text-muted-foreground", className)} />;
	}
	return (
		<img
			src={src}
			alt=""
			loading="lazy"
			decoding="async"
			className={cn(
				"object-contain dark:[filter:drop-shadow(0_0_1px_rgba(255,255,255,0.75))]",
				className,
			)}
			onError={() => setBroken(src)}
		/>
	);
};

interface Props {
	/** The source whose templates are shown, `CATALOG`, or none for all. */
	value?: string;
	onChange: (value: string | undefined) => void;
}

export const TemplateSources = ({ value, onChange }: Props) => {
	const [open, setOpen] = useState(false);
	const [url, setUrl] = useState("");
	const [sshKeyId, setSshKeyId] = useState("");
	const utils = api.useUtils();
	const sources = useTemplateSources(true);
	const { data: permissions } = api.user.getPermissions.useQuery();
	const isSsh = /^(ssh:\/\/|[^/\s]+@)/.test(url.trim());
	const { data: keys = [] } = api.sshKey.allForApps.useQuery(undefined, {
		enabled: open && isSsh,
	});
	const add = api.compose.addTemplateSource.useMutation();
	const refresh = api.compose.refreshTemplateSource.useMutation();
	const remove = api.compose.removeTemplateSource.useMutation();
	const mayChange = !!permissions?.organization.update;

	const reload = () =>
		Promise.all([
			utils.compose.templateSources.invalidate(),
			utils.compose.templates.invalidate(),
			utils.compose.getTags.invalidate(),
		]);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		event.stopPropagation();
		try {
			const added = await add.mutateAsync({
				url,
				sshKeyId: isSsh ? sshKeyId : undefined,
			});
			await reload();
			setUrl("");
			onChange(added.sourceId);
			setOpen(false);
			toast.success(
				`${added.name}: ${added.templates} ${added.templates === 1 ? "template" : "templates"} added`,
			);
		} catch (error) {
			toast.error((error as Error).message);
		}
	};

	const attempt = async (work: () => Promise<unknown>, done: string) => {
		try {
			await work();
			await reload();
			toast.success(done);
		} catch (error) {
			toast.error((error as Error).message);
		}
	};

	const choose = (next: string | undefined) => {
		onChange(next);
		setOpen(false);
	};

	const row = (selected: boolean) =>
		cn(
			"flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent",
			selected && "bg-accent font-medium",
		);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					variant="outline"
					aria-label="Template sources"
					className={cn("shrink-0 gap-2", value && "border-muted-foreground/30")}
				>
					<Library className="size-4" />
					<span className="hidden sm:inline">Sources</span>
					{sources.length > 0 && (
						<span className="rounded bg-muted px-1.5 text-xs">
							{sources.length + 1}
						</span>
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="grid w-[min(26rem,calc(100vw-2rem))] gap-3 p-3"
			>
				<div className="grid max-h-64 grid-cols-[minmax(0,1fr)] gap-0.5 overflow-y-auto">
					<button
						type="button"
						className={row(!value)}
						onClick={() => choose(undefined)}
					>
						<LayoutTemplate className="size-4 shrink-0" />
						All templates
					</button>
					<button
						type="button"
						className={row(value === CATALOG)}
						onClick={() => choose(CATALOG)}
					>
						<Library className="size-4 shrink-0" />
						Community catalog
					</button>
					{sources.map((source) => {
						const Icon = iconOf(source);
						const { sourceId } = source;
						const isReading =
							refresh.isPending && refresh.variables?.sourceId === sourceId;
						return (
							<div key={sourceId} className="flex items-center gap-1">
								<button
									type="button"
									title={source.error ?? source.url}
									className={row(value === sourceId)}
									onClick={() => choose(sourceId)}
								>
									<Icon className="size-4 shrink-0" />
									<span className="min-w-0 flex-1">
										<span className="block truncate">{source.name}</span>
										<span
											className={cn(
												"block truncate text-xs font-normal text-muted-foreground",
												source.error && "text-destructive",
											)}
										>
											{source.error ??
												source.url.replace(/^https?:\/\//, "") +
													(source.folder && `/${source.folder}`)}
										</span>
									</span>
									<span className="text-xs text-muted-foreground tabular-nums">
										{source.templates}
									</span>
								</button>
								{mayChange && (
									<>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											className="size-8 shrink-0"
											aria-label={`Read ${source.name} again`}
											disabled={isReading}
											onClick={() =>
												attempt(
													() => refresh.mutateAsync({ sourceId }),
													`${source.name} is up to date`,
												)
											}
										>
											<RefreshCw
												className={cn("size-3.5", isReading && "animate-spin")}
											/>
										</Button>
										<DialogAction
											title={`Remove ${source.name}`}
											description="Its templates disappear from this list. Services that you made from them stay."
											type="destructive"
											onClick={() =>
												attempt(async () => {
													await remove.mutateAsync({ sourceId });
													if (value === sourceId) onChange(undefined);
												}, `${source.name} removed`)
											}
										>
											<Button
												type="button"
												variant="ghost"
												size="icon"
												className="size-8 shrink-0"
												aria-label={`Remove ${source.name}`}
											>
												<Trash2 className="size-3.5" />
											</Button>
										</DialogAction>
									</>
								)}
							</div>
						);
					})}
				</div>
				{mayChange && (
					<form className="grid gap-2 border-t pt-3" onSubmit={submit}>
						<Label htmlFor="template-source-url">Add a source</Label>
						<div className="flex gap-2">
							<Input
								id="template-source-url"
								placeholder="https://github.com/owner/name"
								autoCapitalize="off"
								autoComplete="off"
								spellCheck={false}
								value={url}
								onChange={(event) => setUrl(event.target.value)}
							/>
							<Button
								type="submit"
								className="shrink-0"
								disabled={!url.trim() || add.isPending}
							>
								{add.isPending ? (
									<Loader2 className="animate-spin" />
								) : (
									<Plus />
								)}
								Add
							</Button>
						</div>
						{isSsh && (
							<Select value={sshKeyId} onValueChange={setSshKeyId}>
								<SelectTrigger aria-label="SSH key">
									<SelectValue placeholder="Choose an SSH key" />
								</SelectTrigger>
								<SelectContent>
									{(keys as { sshKeyId: string; name: string }[]).map((key) => (
										<SelectItem key={key.sshKeyId} value={key.sshKeyId}>
											{key.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
						<p className="text-xs text-muted-foreground">
							A GitHub, Bitbucket, GitLab or other Git repository, one of its
							folders, or a template site. Every folder with a Compose file
							becomes a template. Private repositories work through your
							connected Git accounts.
						</p>
					</form>
				)}
			</PopoverContent>
		</Popover>
	);
};

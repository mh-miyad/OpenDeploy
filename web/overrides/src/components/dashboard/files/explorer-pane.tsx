import { useDraggable, useDroppable } from "@dnd-kit/core";
import { format } from "date-fns";
import {
	Archive,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	CalendarClock,
	ClipboardPaste,
	Copy,
	CopyPlus,
	Download,
	FilePlus2,
	FolderOpen,
	FolderPlus,
	FolderUp,
	LayoutGrid,
	Link2,
	List,
	Loader2,
	PackageOpen,
	Pencil,
	RefreshCw,
	Scissors,
	Search,
	ShieldCheck,
	Trash2,
	Upload as UploadIcon,
} from "lucide-react";
import {
	Fragment,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { EmptyState } from "~/components/shared/list-states";
import { Button } from "~/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
} from "~/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { FileIcon } from "./file-icon";
import {
	type Clipboard,
	type Entry,
	formatSize,
	isArchive,
	isBucket,
	join,
	type Location,
	parentOf,
} from "./types";
import { droppedFiles, type FileActions, type Upload } from "./use-file-actions";

const PAGE = 500;

export type Request =
	| { kind: "edit"; file: Location }
	| { kind: "backup"; folder: Location }
	| { kind: "newFolder" | "newFile"; at: Location }
	| { kind: "rename"; at: Location; entry: Entry }
	| { kind: "compress"; at: Location; names: string[] }
	| { kind: "rights"; at: Location; entry: Entry }
	| { kind: "delete"; at: Location; names: string[] };

export interface DragData {
	from: Location;
	names: string[];
}

interface Props {
	id: string;
	at: Location;
	placeName: string;
	active: boolean;
	/** Shows which of two panes takes the shortcuts. */
	isMarked: boolean;
	view: "list" | "grid";
	clipboard: Clipboard | null;
	actions: FileActions;
	onActivate: () => void;
	onNavigate: (path: string) => void;
	onView: (view: "list" | "grid") => void;
	onClipboard: (clipboard: Clipboard | null) => void;
	onRequest: (request: Request) => void;
	extra?: ReactNode;
}

const downloadLink = ({ place, path }: Location) =>
	`/api/files/download?${new URLSearchParams({ place, path })}`;

export const ExplorerPane = ({
	id,
	at,
	placeName,
	active,
	isMarked,
	view,
	clipboard,
	actions,
	onActivate,
	onNavigate,
	onView,
	onClipboard,
	onRequest,
	extra,
}: Props) => {
	const { data, error, isPending, isFetching, refetch } =
		api.files.list.useQuery(at, { refetchOnWindowFocus: false });
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [filter, setFilter] = useState("");
	const [shown, setShown] = useState(PAGE);
	const [isDropping, setIsDropping] = useState(false);
	const history = useRef({ back: [] as string[], forward: [] as string[] });
	const anchor = useRef<string>(undefined);
	const filesInput = useRef<HTMLInputElement>(null);
	const folderInput = useRef<HTMLInputElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const bucket = isBucket(at.place);

	const entries = useMemo(() => {
		const all = (data?.entries ?? []) as Entry[];
		const wanted = filter.trim().toLowerCase();
		return wanted
			? all.filter(({ name }) => name.toLowerCase().includes(wanted))
			: all;
	}, [data, filter]);
	const names = useMemo(
		() => entries.filter(({ name }) => selected.has(name)).map((e) => e.name),
		[entries, selected],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: another folder starts afresh
	useEffect(() => {
		setSelected(new Set());
		setFilter("");
		setShown(PAGE);
		anchor.current = undefined;
		// The row that was opened is gone and took the focus with it.
		if (active) body.current?.focus({ preventScroll: true });
	}, [at.place, at.path]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the paths of another place mean nothing here
	useEffect(() => {
		history.current = { back: [], forward: [] };
	}, [at.place]);

	const go = (path: string) => {
		if (path === at.path) return;
		history.current.back.push(at.path);
		history.current.forward = [];
		onNavigate(path);
	};
	const step = (from: "back" | "forward", to: "back" | "forward") => {
		const path = history.current[from].pop();
		if (path === undefined) return;
		history.current[to].push(at.path);
		onNavigate(path);
	};

	const open = (entry: Entry) => {
		const path = join(at.path, entry.name);
		// Only the server knows whether a link leads to a folder.
		if (entry.isFolder || entry.isLink) return go(path);
		if (isArchive(entry.name)) return setSelected(new Set([entry.name]));
		onRequest({ kind: "edit", file: { place: at.place, path } });
	};

	const select = (event: MouseEvent, name: string) => {
		if (event.shiftKey && anchor.current) {
			const from = entries.findIndex((e) => e.name === anchor.current);
			const to = entries.findIndex((e) => e.name === name);
			const [start, end] = from < to ? [from, to] : [to, from];
			setSelected(new Set(entries.slice(start, end + 1).map((e) => e.name)));
			return;
		}
		anchor.current = name;
		if (event.ctrlKey || event.metaKey) {
			const next = new Set(selected);
			if (!next.delete(name)) next.add(name);
			setSelected(next);
			return;
		}
		setSelected(new Set([name]));
	};

	const take = (move: boolean, which = names) => {
		if (which.length > 0) onClipboard({ ...at, names: which, move });
	};
	const paste = (to = at) => {
		if (!clipboard) return;
		actions.transfer(clipboard, clipboard.names, to, clipboard.move);
		if (clipboard.move) onClipboard(null);
	};
	const duplicate = (which: string[]) =>
		actions.transfer(at, which, at, false);

	const onKeyDown = (event: KeyboardEvent) => {
		const target = event.target as HTMLElement;
		if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
		const control = event.ctrlKey || event.metaKey;
		const one = entries.find(({ name }) => name === names[0]);
		const key = event.key.toLowerCase();
		const run: (() => void) | undefined = control
			? {
					a: () => setSelected(new Set(entries.map((e) => e.name))),
					c: () => take(false),
					x: () => take(true),
					v: () => paste(),
				}[key]
			: {
					delete: () =>
						names.length > 0 && onRequest({ kind: "delete", at, names }),
					f2: () =>
						names.length === 1 &&
						one &&
						onRequest({ kind: "rename", at, entry: one }),
					enter: () => one && open(one),
					backspace: () => go(parentOf(at.path)),
					escape: () => setSelected(new Set()),
				}[key];
		if (key === "enter" && target.tagName === "BUTTON" && !one) return;
		if (!run) return;
		event.preventDefault();
		run();
	};

	const pick = (list: FileList | null) => {
		const files: Upload[] = [...(list ?? [])].map((file) => ({
			file,
			name: file.webkitRelativePath || file.name,
		}));
		actions.upload(at, files);
	};

	const { setNodeRef, isOver } = useDroppable({
		id: `${id}:here`,
		data: { to: at },
	});

	const parts = at.path.split("/").filter(Boolean);
	const cut =
		clipboard?.move &&
		clipboard.place === at.place &&
		clipboard.path === at.path
			? clipboard.names
			: [];

	const menu = (entry: Entry) => {
		const which = selected.has(entry.name) ? names : [entry.name];
		const single = which.length === 1;
		const path = join(at.path, entry.name);
		return (
			<ContextMenuContent className="w-56">
				{single && (
					<ContextMenuItem onSelect={() => open(entry)}>
						{entry.isFolder ? <FolderOpen /> : <Pencil />}
						{entry.isFolder ? "Open" : "Open and edit"}
						<ContextMenuShortcut>Enter</ContextMenuShortcut>
					</ContextMenuItem>
				)}
				{single && (!entry.isFolder || !bucket) && (
					<ContextMenuItem asChild>
						<a href={downloadLink({ place: at.place, path })} download>
							<Download />
							{entry.isFolder ? "Download as .tar.gz" : "Download"}
						</a>
					</ContextMenuItem>
				)}
				<ContextMenuSeparator />
				<ContextMenuItem onSelect={() => take(false, which)}>
					<Copy />
					Copy
					<ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
				</ContextMenuItem>
				<ContextMenuItem onSelect={() => take(true, which)}>
					<Scissors />
					Cut
					<ContextMenuShortcut>Ctrl+X</ContextMenuShortcut>
				</ContextMenuItem>
				{clipboard && single && entry.isFolder && (
					<ContextMenuItem onSelect={() => paste({ place: at.place, path })}>
						<ClipboardPaste />
						Paste into this folder
					</ContextMenuItem>
				)}
				<ContextMenuItem onSelect={() => duplicate(which)}>
					<CopyPlus />
					Duplicate
				</ContextMenuItem>
				{single && (
					<ContextMenuItem
						onSelect={() => onRequest({ kind: "rename", at, entry })}
					>
						<Pencil />
						Rename
						<ContextMenuShortcut>F2</ContextMenuShortcut>
					</ContextMenuItem>
				)}
				{!bucket && (
					<>
						<ContextMenuSeparator />
						<ContextMenuItem
							onSelect={() => onRequest({ kind: "compress", at, names: which })}
						>
							<Archive />
							Compress
						</ContextMenuItem>
						{single && isArchive(entry.name) && (
							<ContextMenuItem onSelect={() => actions.extract(at, entry.name)}>
								<PackageOpen />
								Extract here
							</ContextMenuItem>
						)}
						{single && entry.isFolder && (
							<ContextMenuItem
								onSelect={() =>
									onRequest({
										kind: "backup",
										folder: { place: at.place, path },
									})
								}
							>
								<CalendarClock />
								Back up automatically
							</ContextMenuItem>
						)}
						{single && (
							<ContextMenuItem
								onSelect={() => onRequest({ kind: "rights", at, entry })}
							>
								<ShieldCheck />
								Permissions
							</ContextMenuItem>
						)}
					</>
				)}
				{single && (
					<ContextMenuItem
						onSelect={() => navigator.clipboard?.writeText(path)}
					>
						<Link2 />
						Copy path
					</ContextMenuItem>
				)}
				<ContextMenuSeparator />
				<ContextMenuItem
					variant="destructive"
					onSelect={() => onRequest({ kind: "delete", at, names: which })}
				>
					<Trash2 />
					Delete{single ? "" : ` ${which.length} items`}
					<ContextMenuShortcut>Del</ContextMenuShortcut>
				</ContextMenuItem>
			</ContextMenuContent>
		);
	};

	return (
		<section
			aria-label={`${placeName}: ${at.path}`}
			className={cn(
				"flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card",
				isMarked && "border-ring/50",
			)}
			onKeyDown={onKeyDown}
			onPointerDownCapture={onActivate}
			onFocusCapture={onActivate}
		>
			<div className="flex flex-wrap items-center gap-1 border-b p-2">
				<IconButton
					label="Back"
					disabled={history.current.back.length === 0}
					onClick={() => step("back", "forward")}
				>
					<ArrowLeft />
				</IconButton>
				<IconButton
					label="Forward"
					disabled={history.current.forward.length === 0}
					onClick={() => step("forward", "back")}
				>
					<ArrowRight />
				</IconButton>
				<IconButton
					label="Up"
					disabled={at.path === "/"}
					onClick={() => go(parentOf(at.path))}
				>
					<ArrowUp />
				</IconButton>
				<nav
					aria-label="Path"
					className="flex min-w-32 flex-1 items-center overflow-x-auto rounded-md border bg-background px-1 text-sm"
				>
					<Crumb
						id={`${id}:crumb:/`}
						to={{ place: at.place, path: "/" }}
						onOpen={go}
						last={parts.length === 0}
					>
						{placeName}
					</Crumb>
					{parts.map((part, index) => {
						const path = `/${parts.slice(0, index + 1).join("/")}`;
						return (
							<Fragment key={path}>
								<span aria-hidden className="text-muted-foreground/60">
									/
								</span>
								<Crumb
									id={`${id}:crumb:${path}`}
									to={{ place: at.place, path }}
									onOpen={go}
									last={index === parts.length - 1}
								>
									{part}
								</Crumb>
							</Fragment>
						);
					})}
				</nav>
				<IconButton label="Refresh" onClick={() => refetch()}>
					<RefreshCw className={cn(isFetching && "animate-spin")} />
				</IconButton>
				{extra}
			</div>
			<div className="flex flex-wrap items-center gap-1.5 border-b px-2 py-1.5">
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button size="sm" variant="secondary">
							<FolderPlus />
							New
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						<DropdownMenuItem
							onSelect={() => onRequest({ kind: "newFolder", at })}
						>
							<FolderPlus />
							Folder
						</DropdownMenuItem>
						<DropdownMenuItem
							onSelect={() => onRequest({ kind: "newFile", at })}
						>
							<FilePlus2 />
							Text file
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button size="sm" variant="secondary">
							<UploadIcon />
							Upload
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						<DropdownMenuItem onSelect={() => filesInput.current?.click()}>
							<UploadIcon />
							Files
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => folderInput.current?.click()}>
							<FolderUp />
							Folder
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				{names.length > 0 && (
					<>
						<IconButton label="Copy" onClick={() => take(false)}>
							<Copy />
						</IconButton>
						<IconButton label="Cut" onClick={() => take(true)}>
							<Scissors />
						</IconButton>
						{!bucket && (
							<IconButton
								label="Compress"
								onClick={() => onRequest({ kind: "compress", at, names })}
							>
								<Archive />
							</IconButton>
						)}
						<IconButton
							label="Delete"
							onClick={() => onRequest({ kind: "delete", at, names })}
						>
							<Trash2 className="text-destructive" />
						</IconButton>
					</>
				)}
				{clipboard && (
					<Button size="sm" variant="outline" onClick={() => paste()}>
						<ClipboardPaste />
						Paste {clipboard.names.length}
					</Button>
				)}
				<div className="relative ml-auto">
					<Search className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						aria-label="Filter this folder"
						placeholder="Filter"
						className="h-9 w-32 pl-8 sm:w-40"
						value={filter}
						onChange={(event) => setFilter(event.target.value)}
					/>
				</div>
				<IconButton
					label={view === "list" ? "Show as grid" : "Show as list"}
					onClick={() => onView(view === "list" ? "grid" : "list")}
				>
					{view === "list" ? <LayoutGrid /> : <List />}
				</IconButton>
				<input
					ref={filesInput}
					type="file"
					multiple
					hidden
					onChange={(event) => {
						pick(event.target.files);
						event.target.value = "";
					}}
				/>
				<input
					ref={folderInput}
					type="file"
					hidden
					{...{ webkitdirectory: "" }}
					onChange={(event) => {
						pick(event.target.files);
						event.target.value = "";
					}}
				/>
			</div>
			<ContextMenu>
				<ContextMenuTrigger asChild>
					{/* biome-ignore lint/a11y/noStaticElementInteractions: takes files from the desktop */}
					{/* biome-ignore lint/a11y/useKeyWithClickEvents: the pane has its own shortcut for this */}
					<div
						ref={(node) => {
							setNodeRef(node);
							body.current = node;
						}}
						// biome-ignore lint/a11y/noNoninteractiveTabindex: the shortcuts need focus
						tabIndex={0}
						className={cn(
							"relative min-h-0 flex-1 overflow-y-auto outline-none",
							(isDropping || isOver) && "bg-primary/5",
						)}
						onClick={(event) => {
							if (event.target === event.currentTarget) setSelected(new Set());
						}}
						onDragOver={(event) => {
							if (!event.dataTransfer.types.includes("Files")) return;
							event.preventDefault();
							setIsDropping(true);
						}}
						onDragLeave={() => setIsDropping(false)}
						onDrop={async (event) => {
							event.preventDefault();
							setIsDropping(false);
							actions.upload(at, await droppedFiles(event.dataTransfer));
						}}
					>
						{isDropping && (
							<div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary/50 bg-background/80 text-sm font-medium">
								Drop to upload here
							</div>
						)}
						{isPending ? (
							<div className="flex h-full items-center justify-center">
								<Loader2 className="size-5 animate-spin text-muted-foreground" />
							</div>
						) : error ? (
							<EmptyState
								className="m-4"
								icon={FolderOpen}
								title="This folder cannot be shown"
								description={error.message}
								action={
									<Button
										size="sm"
										variant="outline"
										onClick={() => go(parentOf(at.path))}
									>
										Go up
									</Button>
								}
							/>
						) : entries.length === 0 ? (
							<EmptyState
								className="m-4"
								icon={FolderOpen}
								title={filter ? "Nothing matches" : "This folder is empty"}
								description={
									filter ? undefined : "Drop files here to upload them."
								}
							/>
						) : (
							<div
								className={
									view === "grid"
										? "grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-1 p-2"
										: "p-1"
								}
							>
								{entries.slice(0, shown).map((entry) => (
									<ContextMenu key={entry.name}>
										<Item
											id={`${id}:${entry.name}`}
											at={at}
											entry={entry}
											view={view}
											isSelected={selected.has(entry.name)}
											isCut={cut.includes(entry.name)}
											names={selected.has(entry.name) ? names : [entry.name]}
											onSelect={select}
											onOpen={open}
											onMenu={() => {
												if (!selected.has(entry.name)) {
													setSelected(new Set([entry.name]));
												}
											}}
										/>
										{menu(entry)}
									</ContextMenu>
								))}
							</div>
						)}
						{entries.length > shown && (
							<div className="flex justify-center p-3">
								<Button
									size="sm"
									variant="outline"
									onClick={() => setShown(shown + PAGE)}
								>
									Show more ({entries.length - shown} left)
								</Button>
							</div>
						)}
					</div>
				</ContextMenuTrigger>
				<ContextMenuContent className="w-52">
					<ContextMenuItem
						onSelect={() => onRequest({ kind: "newFolder", at })}
					>
						<FolderPlus />
						New folder
					</ContextMenuItem>
					<ContextMenuItem onSelect={() => onRequest({ kind: "newFile", at })}>
						<FilePlus2 />
						New text file
					</ContextMenuItem>
					<ContextMenuItem onSelect={() => filesInput.current?.click()}>
						<UploadIcon />
						Upload files
					</ContextMenuItem>
					<ContextMenuSeparator />
					<ContextMenuItem disabled={!clipboard} onSelect={() => paste()}>
						<ClipboardPaste />
						Paste
						<ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
					</ContextMenuItem>
					{!bucket && at.path !== "/" && (
						<ContextMenuItem
							onSelect={() => onRequest({ kind: "backup", folder: at })}
						>
							<CalendarClock />
							Back up this folder
						</ContextMenuItem>
					)}
				</ContextMenuContent>
			</ContextMenu>
			<footer className="flex items-center gap-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
				<span>
					{names.length > 0
						? `${names.length} of ${entries.length} selected`
						: `${entries.length} items`}
				</span>
				{data?.total > (data?.entries?.length ?? 0) && (
					<span>Only the first {data.entries.length} can be shown</span>
				)}
			</footer>
		</section>
	);
};

const IconButton = ({
	label,
	children,
	...props
}: {
	label: string;
	children: ReactNode;
	disabled?: boolean;
	onClick: () => void;
}) => (
	<Button
		type="button"
		size="icon-sm"
		variant="ghost"
		aria-label={label}
		title={label}
		{...props}
	>
		{children}
	</Button>
);

const Crumb = ({
	id,
	to,
	last,
	onOpen,
	children,
}: {
	id: string;
	to: Location;
	last: boolean;
	onOpen: (path: string) => void;
	children: ReactNode;
}) => {
	const { setNodeRef, isOver } = useDroppable({ id, data: { to } });
	return (
		<button
			ref={setNodeRef}
			type="button"
			aria-current={last ? "page" : undefined}
			onClick={() => onOpen(to.path)}
			className={cn(
				"flex-none rounded px-1.5 py-1.5 whitespace-nowrap hover:bg-accent",
				last ? "font-medium" : "text-muted-foreground",
				isOver && "bg-primary/15 ring-1 ring-primary",
			)}
		>
			{children}
		</button>
	);
};

const Item = ({
	id,
	at,
	entry,
	view,
	isSelected,
	isCut,
	names,
	onSelect,
	onOpen,
	onMenu,
}: {
	id: string;
	at: Location;
	entry: Entry;
	view: "list" | "grid";
	isSelected: boolean;
	isCut: boolean;
	names: string[];
	onSelect: (event: MouseEvent, name: string) => void;
	onOpen: (entry: Entry) => void;
	onMenu: () => void;
}) => {
	const drag = useDraggable({
		id,
		data: { from: at, names } satisfies DragData,
	});
	const drop = useDroppable({
		id: `${id}:into`,
		data: { to: { place: at.place, path: join(at.path, entry.name) } },
		disabled: !entry.isFolder || drag.isDragging,
	});
	const modified = entry.modified
		? format(new Date(entry.modified * 1000), "yyyy-MM-dd HH:mm")
		: "";
	return (
		<ContextMenuTrigger asChild onContextMenu={onMenu}>
			<button
				type="button"
				ref={(node) => {
					drag.setNodeRef(node);
					drop.setNodeRef(node);
				}}
				{...drag.listeners}
				aria-pressed={isSelected}
				title={entry.name}
				onClick={(event) => onSelect(event, entry.name)}
				onDoubleClick={() => onOpen(entry)}
				className={cn(
					"w-full rounded-md text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50",
					view === "grid"
						? "flex flex-col items-center gap-1.5 p-3 text-center"
						: "flex items-center gap-3 px-2 py-1.5",
					isSelected && "bg-primary/10 hover:bg-primary/15",
					drop.isOver && "bg-primary/15 ring-1 ring-primary",
					(isCut || drag.isDragging) && "opacity-50",
				)}
			>
				<FileIcon
					entry={entry}
					className={view === "grid" ? "size-10 stroke-[1.25]" : "size-4 flex-none"}
				/>
				{view === "grid" ? (
					<span className="line-clamp-2 w-full text-xs break-words">
						{entry.name}
					</span>
				) : (
					<>
						<span className="min-w-0 flex-1 truncate">{entry.name}</span>
						{entry.mode && (
							<span className="hidden w-28 flex-none truncate font-mono text-xs text-muted-foreground xl:block">
								{entry.mode} {entry.owner}
							</span>
						)}
						<span className="w-16 flex-none text-right text-xs text-muted-foreground tabular-nums">
							{entry.isFolder ? "" : formatSize(entry.size)}
						</span>
						<span className="hidden w-32 flex-none text-right text-xs text-muted-foreground tabular-nums md:block">
							{modified}
						</span>
					</>
				)}
			</button>
		</ContextMenuTrigger>
	);
};

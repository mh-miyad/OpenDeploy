import {
	type CollisionDetection,
	DndContext,
	type DragEndEvent,
	DragOverlay,
	type DragStartEvent,
	PointerSensor,
	pointerWithin,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
	CalendarClock,
	Columns2,
	Database,
	FolderCog,
	FolderOpen,
	HardDrive,
	Home,
	type LucideIcon,
	Plus,
	ScrollText,
	Server,
	SquareTerminal,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { TerminalModal } from "~/components/dashboard/settings/web-server/terminal-modal";
import { EmptyState } from "~/components/shared/list-states";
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
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { BackupDialog } from "./backup-dialog";
import { EditorDialog } from "./editor-dialog";
import { type DragData, ExplorerPane, type Request } from "./explorer-pane";
import { FileIcon } from "./file-icon";
import { isForm, RequestDialog } from "./request-dialog";
import { type Clipboard, isBucket, join, type Location, type Place } from "./types";
import { useFileActions } from "./use-file-actions";

const SHORTCUTS: [string, string, LucideIcon][] = [
	["Home", "/root", Home],
	["Panel and apps", "/etc/dokploy", FolderCog],
	["Volumes", "/var/lib/docker/volumes", Database],
	["Logs", "/var/log", ScrollText],
];
const VIEW_KEY = "files-view";

interface Question {
	title: string;
	description: string;
	action: string;
	onConfirm: () => void;
}

interface DropData {
	to: Location;
	kind?: "bar";
}

/**
 * Rows that are scrolled out of sight still have a place on the screen, so a row only counts
 * while the pointer is over the visible part of its list.
 */
const underPointer: CollisionDetection = (args) => {
	const hits = pointerWithin(args);
	const bars = hits.filter(({ id }) => /^place:|^\w+:crumb:/.test(String(id)));
	if (bars.length > 0) return bars;
	const list = hits.find(({ id }) => String(id).endsWith(":here"));
	if (!list) return [];
	const pane = String(list.id).slice(0, -"here".length);
	const rows = hits.filter(
		({ id }) => id !== list.id && String(id).startsWith(pane),
	);
	return rows.length > 0 ? rows : [list];
};

export const FileManager = () => {
	const search = useSearch({ strict: false }) as Partial<Location>;
	const navigate = useNavigate();
	const { data: places, error } = api.files.places.useQuery();
	const [split, setSplit] = useState<Location | null>(null);
	const [active, setActive] = useState<"left" | "right">("left");
	const [clipboard, setClipboard] = useState<Clipboard | null>(null);
	const [question, setQuestion] = useState<Question | null>(null);
	const [request, setRequest] = useState<Request | null>(null);
	const [showBackups, setShowBackups] = useState(false);
	const [dragged, setDragged] = useState<DragData | null>(null);
	const [view, setView] = useState<"list" | "grid">(() =>
		localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list",
	);
	const keys = useRef({ copy: false, move: false });
	const actions = useFileActions(setQuestion);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
	);

	useEffect(() => localStorage.setItem(VIEW_KEY, view), [view]);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			keys.current = {
				copy: event.ctrlKey || event.altKey || event.metaKey,
				move: event.shiftKey,
			};
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("keyup", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("keyup", onKey);
		};
	}, []);

	const servers = (places?.servers ?? []) as Place[];
	const buckets = (places?.buckets ?? []) as Place[];
	const all = [...servers, ...buckets];
	const startOf = (place: string) => (isBucket(place) ? "/" : "/root");
	const place = search.place ?? all[0]?.id;
	const left: Location | null = place
		? { place, path: search.path ?? startOf(place) }
		: null;
	const current = active === "right" && split ? split : left;

	const show = (to: Location, side = active) => {
		if (side === "right" && split) return setSplit(to);
		navigate({ to: "/files" as string, search: { ...to } as never });
	};

	const onDragEnd = ({ active: item, over }: DragEndEvent) => {
		setDragged(null);
		const from = item.data.current as DragData | undefined;
		const to = (over?.data.current as DropData | undefined)?.to;
		if (!from || !to) return;
		const samePlace = from.from.place === to.place;
		const move = samePlace ? !keys.current.copy : keys.current.move;
		const intoItself = from.names.some(
			(name) => samePlace && join(from.from.path, name) === to.path,
		);
		if (intoItself) return;
		if (move && samePlace && from.from.path === to.path) return;
		actions.transfer(from.from, from.names, to, move);
	};

	const title = (
		<h1 className="text-xl font-semibold tracking-[-0.01em]">Files</h1>
	);
	if (error) {
		return (
			<div className="flex flex-col gap-5 p-6">
				{title}
				<EmptyState
					icon={FolderOpen}
					title="Files cannot be shown"
					description={error.message}
				/>
			</div>
		);
	}
	if (!left || !current) return null;

	const pane = (side: "left" | "right", at: Location, extra?: ReactNode) => (
		<ExplorerPane
			key={side}
			id={side}
			at={at}
			placeName={all.find(({ id }) => id === at.place)?.name ?? "Unknown"}
			active={active === side}
			isMarked={!!split && active === side}
			view={view}
			clipboard={clipboard}
			actions={actions}
			onActivate={() => setActive(side)}
			onNavigate={(path) => show({ place: at.place, path }, side)}
			onView={setView}
			onClipboard={setClipboard}
			onRequest={setRequest}
			extra={extra}
		/>
	);
	const deleting = request?.kind === "delete" ? request : null;

	return (
		<DndContext
			sensors={sensors}
			collisionDetection={underPointer}
			onDragStart={({ active: item }: DragStartEvent) =>
				setDragged(item.data.current as DragData)
			}
			onDragCancel={() => setDragged(null)}
			onDragEnd={onDragEnd}
		>
			<div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row lg:p-4">
				<aside className="flex flex-none gap-1 overflow-auto lg:w-56 lg:flex-col">
					<div className="px-2 pt-2 pb-3 max-lg:sr-only">{title}</div>
					<Heading>Servers</Heading>
					{servers.map(({ id, name }) => (
						<PlaceButton
							key={id}
							id={id}
							icon={Server}
							isCurrent={current.place === id && !isShortcut(current.path)}
							onOpen={() => show({ place: id, path: "/" })}
						>
							{name}
						</PlaceButton>
					))}
					{!isBucket(current.place) &&
						SHORTCUTS.map(([label, path, icon]) => (
							<PlaceButton
								key={path}
								id={path}
								icon={icon}
								indented
								dropTo={{ place: current.place, path }}
								isCurrent={current.path === path}
								onOpen={() => show({ place: current.place, path })}
							>
								{label}
							</PlaceButton>
						))}
					<Heading>Buckets</Heading>
					{buckets.map(({ id, name }) => (
						<PlaceButton
							key={id}
							id={id}
							icon={HardDrive}
							dropTo={{ place: id, path: "/" }}
							isCurrent={current.place === id}
							onOpen={() => show({ place: id, path: "/" })}
						>
							{name}
						</PlaceButton>
					))}
					<Button
						asChild
						size="sm"
						variant="ghost"
						className="flex-none justify-start text-muted-foreground"
					>
						<Link
							to="/settings/$section"
							params={{ section: "destinations" }}
						>
							<Plus />
							Add S3 or MinIO
						</Link>
					</Button>
					<div className="flex gap-1 lg:mt-auto lg:flex-col">
						<Button
							size="sm"
							variant="outline"
							className="flex-none lg:justify-start"
							onClick={() => setShowBackups(true)}
						>
							<CalendarClock />
							Folder backups
						</Button>
						{!isBucket(current.place) && (
							<TerminalModal
								key={current.place}
								asButton
								serverId={current.place.replace("server:", "")}
							>
								<Button
									size="sm"
									variant="outline"
									className="flex-none lg:justify-start"
								>
									<SquareTerminal />
									Terminal
								</Button>
							</TerminalModal>
						)}
					</div>
				</aside>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 md:flex-row">
					{pane(
						"left",
						left,
						!split && (
							<Button
								size="icon-sm"
								variant="ghost"
								aria-label="Two folders side by side"
								title="Two folders side by side"
								onClick={() => {
									setSplit(left);
									setActive("right");
								}}
							>
								<Columns2 />
							</Button>
						),
					)}
					{split &&
						pane(
							"right",
							split,
							<Button
								size="icon-sm"
								variant="ghost"
								aria-label="Close this side"
								title="Close this side"
								onClick={() => {
									setSplit(null);
									setActive("left");
								}}
							>
								<X />
							</Button>,
						)}
				</div>
			</div>
			<DragOverlay dropAnimation={null}>
				{dragged && (
					<div className="flex w-fit items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg">
						<FileIcon
							entry={{
								name: dragged.names[0] ?? "",
								isFolder: false,
								isLink: false,
							}}
							className="size-4"
						/>
						{dragged.names.length === 1
							? dragged.names[0]
							: `${dragged.names.length} items`}
					</div>
				)}
			</DragOverlay>
			<EditorDialog
				file={request?.kind === "edit" ? request.file : null}
				onClose={() => setRequest(null)}
			/>
			<BackupDialog
				open={showBackups || request?.kind === "backup"}
				folder={request?.kind === "backup" ? request.folder : null}
				buckets={buckets}
				onClose={() => {
					setShowBackups(false);
					setRequest(null);
				}}
			/>
			{isForm(request) && (
				<RequestDialog
					request={request}
					actions={actions}
					onClose={() => setRequest(null)}
				/>
			)}
			<Ask
				question={
					deleting && {
						title:
							deleting.names.length === 1
								? `Delete ${deleting.names[0]}?`
								: `Delete ${deleting.names.length} items?`,
						description:
							"There is no trash on a server: what is deleted is gone, with everything in deleted folders.",
						action: "Delete",
						onConfirm: () => actions.remove(deleting.at, deleting.names),
					}
				}
				onClose={() => setRequest(null)}
			/>
			<Ask question={question} onClose={() => setQuestion(null)} />
		</DndContext>
	);
};

const isShortcut = (path: string) => SHORTCUTS.some(([, own]) => own === path);

const Heading = ({ children }: { children: ReactNode }) => (
	<h2 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground max-lg:hidden">
		{children}
	</h2>
);

const PlaceButton = ({
	id,
	icon: Icon,
	isCurrent,
	indented,
	dropTo,
	onOpen,
	children,
}: {
	id: string;
	icon: LucideIcon;
	isCurrent: boolean;
	indented?: boolean;
	dropTo?: Location;
	onOpen: () => void;
	children: ReactNode;
}) => {
	const { setNodeRef, isOver } = useDroppable({
		id: `place:${id}`,
		data: { to: dropTo },
		disabled: !dropTo,
	});
	return (
		<button
			ref={setNodeRef}
			type="button"
			aria-current={isCurrent ? "true" : undefined}
			onClick={onOpen}
			className={cn(
				"flex flex-none items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm whitespace-nowrap hover:bg-accent",
				indented && "lg:ml-4",
				isCurrent && "bg-accent font-medium",
				isOver && "bg-primary/15 ring-1 ring-primary",
			)}
		>
			<Icon className="size-4 flex-none text-muted-foreground" />
			<span className="truncate">{children}</span>
		</button>
	);
};

const Ask = ({
	question,
	onClose,
}: {
	question: Question | null;
	onClose: () => void;
}) => (
	<AlertDialog open={!!question} onOpenChange={(open) => !open && onClose()}>
		<AlertDialogContent>
			<AlertDialogHeader>
				<AlertDialogTitle className="break-words">
					{question?.title}
				</AlertDialogTitle>
				<AlertDialogDescription>{question?.description}</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogCancel>Cancel</AlertDialogCancel>
				<AlertDialogAction
					variant="destructive"
					onClick={() => question?.onConfirm()}
				>
					{question?.action}
				</AlertDialogAction>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
);

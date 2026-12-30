import { useState } from "react";
import { toast } from "sonner";
import type { Request } from "~/components/dashboard/files/explorer-pane";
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
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";
import { errorText, join } from "./types";
import type { FileActions } from "./use-file-actions";

type Form = Exclude<Request, { kind: "edit" | "backup" | "delete" }>;

export const isForm = (request: Request | null): request is Form =>
	!!request && !["edit", "backup", "delete"].includes(request.kind);

const TEXT = {
	newFolder: { title: "New folder", label: "Name", action: "Create" },
	newFile: { title: "New text file", label: "Name", action: "Create" },
	rename: { title: "Rename", label: "New name", action: "Rename" },
	compress: { title: "Compress", label: "Archive name", action: "Compress" },
	rights: { title: "Permissions", label: "Mode", action: "Save" },
} as const;

const initial = (request: Form) => {
	if (request.kind === "rename") return request.entry.name;
	if (request.kind === "rights") return request.entry.mode ?? "";
	if (request.kind === "compress") {
		const [first] = request.names;
		return `${request.names.length === 1 ? first : "archive"}.zip`;
	}
	return "";
};

interface Props {
	request: Form;
	actions: FileActions;
	onClose: () => void;
}

export const RequestDialog = ({ request, actions, onClose }: Props) => {
	const [value, setValue] = useState(() => initial(request));
	const [owner, setOwner] = useState(
		request.kind === "rights" ? (request.entry.owner ?? "") : "",
	);
	const [deep, setDeep] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const create = api.files.create.useMutation();
	const rename = api.files.rename.useMutation();
	const rights = api.files.rights.useMutation();
	const { title, label, action } = TEXT[request.kind];
	const { at } = request;

	const work = async () => {
		switch (request.kind) {
			case "newFolder":
			case "newFile":
				return create.mutateAsync({
					...at,
					name: value.trim(),
					kind: request.kind === "newFolder" ? "folder" : "file",
				});
			case "rename":
				return rename.mutateAsync({
					place: at.place,
					path: join(at.path, request.entry.name),
					name: value.trim(),
				});
			case "rights":
				return rights.mutateAsync({
					place: at.place,
					path: join(at.path, request.entry.name),
					mode: value.trim(),
					owner: owner.trim() === request.entry.owner ? "" : owner.trim(),
					deep,
				});
			case "compress":
				actions.compress(at, request.names, value.trim());
		}
	};

	const submit = async () => {
		setIsBusy(true);
		try {
			await work();
			actions.refresh();
			onClose();
		} catch (error) {
			toast.error(errorText(error));
		}
		setIsBusy(false);
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<form
					className="grid gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						submit();
					}}
				>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						<DialogDescription className="truncate font-mono text-xs">
							{"entry" in request
								? join(at.path, request.entry.name)
								: at.path}
						</DialogDescription>
					</DialogHeader>
					<div className="grid gap-2">
						<Label htmlFor="file-value">{label}</Label>
						<Input
							id="file-value"
							autoFocus
							required
							autoComplete="off"
							className={request.kind === "rights" ? "font-mono" : undefined}
							value={value}
							onChange={(event) => setValue(event.target.value)}
						/>
						{request.kind === "compress" && (
							<p className="text-xs text-muted-foreground">
								End it in .zip or .tar.gz.
							</p>
						)}
					</div>
					{request.kind === "rights" && (
						<>
							<div className="grid gap-2">
								<Label htmlFor="file-owner">Owner (user or user:group)</Label>
								<Input
									id="file-owner"
									className="font-mono"
									value={owner}
									onChange={(event) => setOwner(event.target.value)}
								/>
							</div>
							{request.entry.isFolder && (
								<div className="flex items-center justify-between gap-4">
									<Label htmlFor="file-deep">
										Also for everything in this folder
									</Label>
									<Switch
										id="file-deep"
										checked={deep}
										onCheckedChange={setDeep}
									/>
								</div>
							)}
						</>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" isLoading={isBusy} disabled={!value.trim()}>
							{action}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
};

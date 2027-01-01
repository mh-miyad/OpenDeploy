import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { api } from "~/utils/api";
import { errorText, join, type Location, nameOf } from "./types";

export interface Upload {
	file: File;
	/** With the folders in it when a whole folder is uploaded. */
	name: string;
}

interface Started {
	jobId?: string | null;
	conflicts?: string[];
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const send = (
	to: Location,
	{ file, name }: Upload,
	replace: boolean,
	onProgress: (sent: number) => void,
) =>
	new Promise<void>((resolve, reject) => {
		const query = new URLSearchParams({ place: to.place, path: to.path, name });
		if (replace) query.set("replace", "yes");
		const request = new XMLHttpRequest();
		request.open("POST", `/api/files/upload?${query}`);
		request.upload.onprogress = (event) => onProgress(event.loaded);
		request.onload = () => {
			if (request.status < 300) return resolve();
			let message = "The upload failed";
			try {
				message = JSON.parse(request.responseText).message ?? message;
			} catch {}
			reject(new Error(message));
		};
		request.onerror = () => reject(new Error("The upload was interrupted"));
		request.send(file);
	});

/** Everything that changes files. Long work runs as a job, whose end is announced in a toast. */
export const useFileActions = (
	ask: (question: {
		title: string;
		description: string;
		action: string;
		onConfirm: () => void;
	}) => void,
) => {
	const utils = api.useUtils();
	const transferFiles = api.files.transfer.useMutation();
	const removeFiles = api.files.remove.useMutation();
	const compressFiles = api.files.compress.useMutation();
	const extractFile = api.files.extract.useMutation();
	const askRef = useRef(ask);
	askRef.current = ask;

	const refresh = useCallback(() => utils.files.list.invalidate(), [utils]);

	const follow = useCallback(
		async (jobId: string) => {
			for (let wait = 250; ; wait = Math.min(wait * 1.5, 3000)) {
				await pause(wait);
				const job = await utils.files.job.fetch({ jobId }, { staleTime: 0 });
				if (job.status === "running") continue;
				if (job.status !== "done") throw new Error(job.last || "It failed");
				return job;
			}
		},
		[utils],
	);

	const run = useCallback(
		(title: string, start: () => Promise<Started>) => {
			const work = async () => {
				const { jobId } = await start();
				if (jobId) await follow(jobId);
				await refresh();
			};
			const promise = work();
			toast.promise(promise, {
				loading: `${title}…`,
				success: `${title}: done`,
				error: (error) => `${title}: ${errorText(error)}`,
			});
			return promise.catch(() => {
				refresh();
			});
		},
		[follow, refresh],
	);

	const transfer = useCallback(
		async (
			from: Location,
			names: string[],
			to: Location,
			move: boolean,
			replace = false,
		) => {
			const title = `${move ? "Move" : "Copy"} ${names.length === 1 ? names[0] : `${names.length} items`}`;
			let conflicts: string[] | undefined;
			await run(title, async () => {
				const started: Started = await transferFiles.mutateAsync({
					place: from.place,
					paths: names.map((name) => join(from.path, name)),
					toPlace: to.place,
					toPath: to.path,
					move,
					replace,
				});
				conflicts = started.conflicts;
				if (conflicts) throw new Error("It exists there already");
				return started;
			});
			if (!conflicts) return;
			const list = conflicts.slice(0, 3).join(", ");
			const more = conflicts.length - 3;
			askRef.current({
				title: conflicts.length === 1 ? `Replace ${list}?` : "Replace files?",
				description: `${list}${more > 0 ? ` and ${more} more` : ""} already ${conflicts.length === 1 ? "exists" : "exist"} in ${nameOf(to.path) || "this place"}. Files of the same name are replaced.`,
				action: "Replace",
				onConfirm: () => transfer(from, names, to, move, true),
			});
		},
		[run, transferFiles.mutateAsync],
	);

	const remove = useCallback(
		(at: Location, names: string[]) =>
			run(
				`Delete ${names.length === 1 ? names[0] : `${names.length} items`}`,
				() =>
					removeFiles.mutateAsync({
						place: at.place,
						paths: names.map((name) => join(at.path, name)),
					}),
			),
		[run, removeFiles.mutateAsync],
	);

	const compress = useCallback(
		(at: Location, names: string[], name: string) =>
			run(`Compress ${name}`, () =>
				compressFiles.mutateAsync({
					place: at.place,
					paths: names.map((item) => join(at.path, item)),
					name,
				}),
			),
		[run, compressFiles.mutateAsync],
	);

	const extract = useCallback(
		(at: Location, name: string) =>
			run(`Extract ${name}`, () =>
				extractFile.mutateAsync({
					place: at.place,
					path: join(at.path, name),
				}),
			),
		[run, extractFile.mutateAsync],
	);

	const upload = useCallback(
		async (to: Location, files: Upload[], replace = false) => {
			if (files.length === 0) return;
			const total = files.reduce((sum, { file }) => sum + file.size, 0) || 1;
			const label =
				files.length === 1 ? files[0]?.name : `${files.length} files`;
			const id = toast.loading(`Upload ${label}…`);
			const taken: Upload[] = [];
			let before = 0;
			try {
				for (const item of files) {
					try {
						await send(to, item, replace, (sent) =>
							toast.loading(
								`Upload ${label}: ${Math.floor((100 * (before + sent)) / total)}%`,
								{ id },
							),
						);
					} catch (error) {
						if (replace || !errorText(error).includes("already exists")) {
							throw error;
						}
						taken.push(item);
					}
					before += item.file.size;
				}
				const done = files.length - taken.length;
				if (done > 0) {
					toast.success(
						done === 1 && files.length === 1
							? `${label} uploaded`
							: `${done} files uploaded`,
						{ id },
					);
				} else {
					toast.dismiss(id);
				}
			} catch (error) {
				toast.error(errorText(error), { id });
			}
			refresh();
			if (taken.length > 0) {
				askRef.current({
					title:
						taken.length === 1
							? `Replace ${taken[0]?.name}?`
							: `Replace ${taken.length} files?`,
					description: "They already exist in this folder.",
					action: "Replace",
					onConfirm: () => upload(to, taken, true),
				});
			}
		},
		[refresh],
	);

	return { transfer, remove, compress, extract, upload, refresh };
};

export type FileActions = ReturnType<typeof useFileActions>;

const readEntries = (reader: FileSystemDirectoryReader) =>
	new Promise<FileSystemEntry[]>((resolve, reject) =>
		reader.readEntries(resolve, reject),
	);

const collect = async (
	entry: FileSystemEntry,
	folder: string,
	into: Upload[],
	skip: (name: string) => boolean,
): Promise<void> => {
	if (skip(entry.name)) return;
	if (entry.isFile) {
		const file = await new Promise<File>((resolve, reject) =>
			(entry as FileSystemFileEntry).file(resolve, reject),
		);
		into.push({ file, name: folder + entry.name });
		return;
	}
	const reader = (entry as FileSystemDirectoryEntry).createReader();
	// The browser hands out at most 100 entries at a time.
	for (;;) {
		const entries = await readEntries(reader);
		if (entries.length === 0) return;
		for (const child of entries) {
			await collect(child, `${folder}${entry.name}/`, into, skip);
		}
	}
};

/** The files that were dragged in from the desktop, with everything in dropped folders. */
export const droppedFiles = async (
	data: DataTransfer,
	skip: (name: string) => boolean = () => false,
): Promise<Upload[]> => {
	const entries = [...data.items]
		.map((item) => item.webkitGetAsEntry())
		.filter((entry) => entry !== null);
	const files: Upload[] = [];
	for (const entry of entries) await collect(entry, "", files, skip);
	return files;
};

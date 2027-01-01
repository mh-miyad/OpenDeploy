import type { Upload } from "~/components/dashboard/files/use-file-actions";

export interface Dropped {
	name: string;
	files: Upload[];
	size: number;
}

export interface Started {
	applicationId: string;
	projectId: string;
	environmentId: string;
	name: string;
	url: string | null;
	warnings: string[];
	jobId: string | null;
}

/** The build installs packages again, and the history of Git only makes the upload slow. */
const SKIPPED = new Set([
	"node_modules",
	".git",
	".DS_Store",
	"Thumbs.db",
	"__MACOSX",
]);

export const isSkipped = (name: string) => SKIPPED.has(name);

/** What build tools call their result, which says nothing about the site. */
const MEANINGLESS =
	/^(dist|build|out|public|www|html|site|output|browser|client|index|website|_site)$/i;

const titleOf = async (files: Upload[]) => {
	const page = files
		.filter(({ name }) => /(^|\/)index\.html$/i.test(name))
		.sort((a, b) => a.name.length - b.name.length)[0];
	if (!page) return "";
	const text = await page.file.slice(0, 64 * 1024).text();
	const title = new DOMParser().parseFromString(text, "text/html").title;
	return title.split(/\s[|–—-]\s/)[0]?.trim() ?? "";
};

const nameFor = async (files: Upload[]) => {
	const first = files[0]?.name ?? "";
	const folder = first.split("/")[0] ?? "";
	const together =
		first.includes("/") &&
		files.every(({ name }) => name.startsWith(`${folder}/`));
	const own =
		together || files.length === 1
			? folder.replace(/\.(zip|html?)$/i, "").trim()
			: "";
	const name =
		own && !MEANINGLESS.test(own) ? own : await titleOf(files);
	return (name || "Website").slice(0, 60).trim();
};

export const isZip = (files: Upload[]) =>
	files.length === 1 && /\.zip$/i.test(files[0]?.name ?? "");

export const read = async (all: Upload[]): Promise<Dropped> => {
	const files = all.filter(({ name }) => !name.split("/").some(isSkipped));
	if (files.length === 0) throw new Error("There are no files in it");
	return {
		name: await nameFor(files),
		files,
		size: files.reduce((sum, { file }) => sum + file.size, 0),
	};
};

/** Sends the files with progress, which `fetch` cannot tell. */
export const send = <T>(
	operation: "application.drop" | "application.dropDeployment",
	fields: Record<string, string>,
	{ files }: Dropped,
	onProgress: (part: number) => void,
) =>
	new Promise<T>((resolve, reject) => {
		const form = new FormData();
		for (const [name, value] of Object.entries(fields)) {
			if (value) form.append(name, value);
		}
		const field = isZip(files) ? "zip" : "files";
		for (const { file, name } of files) form.append(field, file, name);
		const request = new XMLHttpRequest();
		request.open("POST", `/api/trpc/${operation}`);
		request.upload.onprogress = ({ loaded, total }) =>
			onProgress(total ? loaded / total : 0);
		request.onload = () => {
			try {
				const { result, error } = JSON.parse(request.responseText);
				if (result) return resolve(result.data.json);
				reject(new Error(error.json?.message ?? error.message));
			} catch {
				reject(new Error(`The upload failed (${request.status})`));
			}
		};
		request.onerror = () => reject(new Error("The upload was interrupted"));
		request.send(form);
	});

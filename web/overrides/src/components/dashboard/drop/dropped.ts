import type { Upload } from "~/components/dashboard/files/use-file-actions";
import { sendInPieces } from "~/lib/send-in-pieces";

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

/**
 * What a browser makes of `FormData`. Put together here, because only a `Blob` can be cut into
 * pieces, and the files are not read into memory for it.
 */
const asForm = (fields: [string, string][], field: string, files: Upload[]) => {
	const boundary = `opendeploy-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const quoted = (name: string) =>
		name
			.replace(/\r?\n|\r/g, "%0D%0A")
			.replace(/"/g, "%22");
	const begin = (name: string, more = "") =>
		`--${boundary}\r\nContent-Disposition: form-data; name="${name}"${more}\r\n\r\n`;
	const parts: BlobPart[] = [];
	for (const [name, value] of fields) parts.push(begin(name), value, "\r\n");
	for (const { file, name } of files) {
		parts.push(begin(field, `; filename="${quoted(name)}"`), file, "\r\n");
	}
	parts.push(`--${boundary}--\r\n`);
	return {
		body: new Blob(parts),
		type: `multipart/form-data; boundary=${boundary}`,
	};
};

export const send = async <T>(
	operation: "application.drop" | "application.dropDeployment",
	fields: Record<string, string>,
	{ files }: Dropped,
	onProgress: (part: number) => void,
): Promise<T> => {
	const { body, type } = asForm(
		Object.entries(fields).filter(([, value]) => value),
		isZip(files) ? "zip" : "files",
		files,
	);
	const answer = await sendInPieces(
		`/api/trpc/${operation}`,
		body,
		type,
		(sent) => onProgress(sent / body.size),
	);
	return JSON.parse(answer).result.data.json;
};

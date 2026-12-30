export interface Entry {
	name: string;
	isFolder: boolean;
	isLink: boolean;
	size: number;
	modified?: number | null;
	mode?: string;
	owner?: string;
}

export interface Place {
	id: string;
	name: string;
}

export interface Location {
	place: string;
	path: string;
}

export interface Clipboard extends Location {
	names: string[];
	move: boolean;
}

export const join = (folder: string, name: string) =>
	`${folder === "/" ? "" : folder}/${name}`;

export const parentOf = (path: string) =>
	path.slice(0, path.lastIndexOf("/")) || "/";

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export const isBucket = (place: string) => place.startsWith("bucket:");

export const formatSize = (bytes: number) => {
	const units = ["B", "KB", "MB", "GB", "TB"];
	let size = bytes;
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit++;
	}
	return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
};

export const isArchive = (name: string) =>
	/\.(zip|tar|tgz|gz|tar\.(gz|bz2|xz|zst))$/i.test(name);

export const errorText = (error: unknown) =>
	error instanceof Error ? error.message : "Something went wrong";

import {
	Database,
	File,
	FileArchive,
	FileCode2,
	FileCog,
	FileImage,
	FileKey2,
	FileSymlink,
	FileTerminal,
	FileText,
	FileVideo,
	Folder,
	FolderSymlink,
	type LucideIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import type { Entry } from "./types";

const KINDS: [RegExp, LucideIcon, string][] = [
	[/\.(zip|tar|t?gz|bz2|xz|zst|rar|7z)$/i, FileArchive, "text-amber-500"],
	[/\.(png|jpe?g|gif|svg|webp|ico|avif|bmp)$/i, FileImage, "text-pink-500"],
	[/\.(mp4|webm|mov|mkv|avi|mp3|wav|flac)$/i, FileVideo, "text-fuchsia-500"],
	[/\.(sh|bash|zsh|fish|ps1)$/i, FileTerminal, "text-emerald-500"],
	[/\.(pem|key|crt|cer|pub|p12)$/i, FileKey2, "text-orange-500"],
	[/\.(sql|sqlite3?|db|dump|rdb)$/i, Database, "text-indigo-500"],
	[
		/\.(tsx?|jsx?|mjs|cjs|py|rb|go|rs|php|java|c|cc|cpp|h|cs|html?|css|scss|vue|svelte)$/i,
		FileCode2,
		"text-sky-500",
	],
	[
		/(\.(ya?ml|json|toml|ini|conf|cfg|env|service|lock)|^\.env.*|^dockerfile.*)$/i,
		FileCog,
		"text-violet-500",
	],
	[/\.(txt|md|log|csv|pdf|docx?)$/i, FileText, "text-muted-foreground"],
];

export const FileIcon = ({
	entry,
	className,
}: {
	entry: Pick<Entry, "name" | "isFolder" | "isLink">;
	className?: string;
}) => {
	if (entry.isFolder) {
		return (
			<Folder
				className={cn("fill-sky-500/20 text-sky-500", className)}
				aria-hidden
			/>
		);
	}
	if (entry.isLink) {
		const Icon = /\.\w+$/.test(entry.name) ? FileSymlink : FolderSymlink;
		return <Icon className={cn("text-teal-500", className)} aria-hidden />;
	}
	const [, Icon, color] = KINDS.find(([names]) => names.test(entry.name)) ?? [
		null,
		File,
		"text-muted-foreground",
	];
	return <Icon className={cn(color, className)} aria-hidden />;
};

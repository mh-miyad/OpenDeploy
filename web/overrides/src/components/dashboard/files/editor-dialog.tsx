import { Loader2, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CodeEditor } from "~/components/shared/code-editor";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { api } from "~/utils/api";
import { errorText, type Location, nameOf } from "./types";

const languageOf = (name: string) => {
	if (/\.json$/i.test(name)) return "json";
	if (/\.(ya?ml)$/i.test(name)) return "yaml";
	if (/\.(css|scss)$/i.test(name)) return "css";
	if (/\.(sh|bash|zsh)$|^dockerfile/i.test(name)) return "shell";
	return "properties";
};

interface Props {
	file: Location | null;
	onClose: () => void;
}

export const EditorDialog = ({ file, onClose }: Props) => (
	<Dialog open={!!file} onOpenChange={(open) => !open && onClose()}>
		<DialogContent className="flex h-[85dvh] flex-col sm:max-w-5xl">
			{file && <Editor key={file.place + file.path} file={file} />}
		</DialogContent>
	</Dialog>
);

const Editor = ({ file }: { file: Location }) => {
	const utils = api.useUtils();
	const { data, error, isPending } = api.files.read.useQuery(file, {
		staleTime: 0,
		gcTime: 0,
		refetchOnWindowFocus: false,
	});
	const [text, setText] = useState<string>();
	const [version, setVersion] = useState<string>();
	const save = api.files.write.useMutation();
	const name = nameOf(file.path);

	useEffect(() => {
		if (typeof data?.content !== "string") return;
		setText(data.content);
		setVersion(data.version);
	}, [data]);

	const onSave = async () => {
		if (text === undefined || save.isPending) return;
		try {
			const saved = await save.mutateAsync({ ...file, content: text, version });
			setVersion(saved.version);
			toast.success(`${name} saved`);
			utils.files.list.invalidate();
		} catch (error) {
			toast.error(errorText(error));
		}
	};

	const problem = error?.message ?? data?.reason;

	return (
		<>
			<DialogHeader className="flex-row items-center justify-between gap-4 pr-8">
				<div className="min-w-0 space-y-1">
					<DialogTitle className="truncate">{name}</DialogTitle>
					<DialogDescription className="truncate font-mono text-xs">
						{file.path}
					</DialogDescription>
				</div>
				{!problem && (
					<Button
						size="sm"
						onClick={onSave}
						isLoading={save.isPending}
						disabled={text === undefined}
					>
						<Save className="size-4" />
						Save
					</Button>
				)}
			</DialogHeader>
			{isPending ? (
				<div className="flex flex-1 items-center justify-center">
					<Loader2 className="size-5 animate-spin text-muted-foreground" />
				</div>
			) : problem ? (
				<p className="m-auto text-sm text-muted-foreground">{problem}</p>
			) : (
				// biome-ignore lint/a11y/noStaticElementInteractions: only catches the save shortcut
				<div
					className="min-h-0 flex-1 overflow-hidden rounded-md border"
					onKeyDown={(event) => {
						if ((event.ctrlKey || event.metaKey) && event.key === "s") {
							event.preventDefault();
							onSave();
						}
					}}
				>
					<CodeEditor
						value={text ?? ""}
						onChange={setText}
						language={languageOf(name)}
						wrapperClassName="h-full"
						className="h-full"
					/>
				</div>
			)}
		</>
	);
};

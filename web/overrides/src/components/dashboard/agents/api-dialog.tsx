import copy from "copy-to-clipboard";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { api } from "~/utils/api";
import type { Installed } from "./types";

const Line = ({ label, text }: { label: string; text: string }) => (
	<div className="flex flex-col gap-1.5">
		<div className="flex items-center justify-between gap-3">
			<span className="text-sm font-medium">{label}</span>
			<Button
				size="sm"
				variant="outline"
				aria-label={`Copy: ${label}`}
				onClick={() => {
					copy(text);
					toast.success("Copied");
				}}
			>
				<Copy className="size-4" />
				Copy
			</Button>
		</div>
		<pre className="overflow-x-auto rounded-xl bg-muted p-3.5 text-xs">
			{text}
		</pre>
	</div>
);

export const ApiDialog = ({
	model,
	onClose,
}: {
	model: Installed | null;
	onClose: () => void;
}) => {
	const { data, error } = api.agents.access.useQuery(
		{ composeId: model?.composeId ?? "" },
		{ enabled: !!model, retry: false },
	);
	const access = data as { url: string | null; key: string | null } | undefined;
	const example = access?.url
		? `curl ${access.url}/chat/completions \\
  -H "Authorization: Bearer ${access.key ?? ""}" \\
  -H "Content-Type: application/json" \\
  -d '{"messages": [{"role": "user", "content": "Hello!"}]}'`
		: "";
	return (
		<Dialog open={!!model} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Use {model?.name} in your apps</DialogTitle>
					<DialogDescription>
						It speaks the same language as the OpenAI API, so most libraries and
						tools work when you enter this address and key.
					</DialogDescription>
				</DialogHeader>
				{error ? (
					<p role="alert" className="text-sm text-destructive">
						{error.message}
					</p>
				) : !access ? null : access.url ? (
					<div className="flex min-w-0 flex-col gap-4">
						<Line label="Address" text={access.url} />
						<Line label="Secret key" text={access.key ?? "No key is set"} />
						<Line label="Try it in a terminal" text={example} />
						{access.url.startsWith("http://") && (
							<p className="text-sm text-destructive">
								This address has no https, so others on the way could read the
								key. Add your own domain with https to the service before real
								use.
							</p>
						)}
						<p className="text-sm text-muted-foreground">
							Programs that ask for the name of a model accept any name here.
							Keep the key on your server. For a website, create a chat
							instead, which needs no key.
						</p>
					</div>
				) : (
					<p className="text-sm text-muted-foreground">
						This model has no public address. Add a domain to its service, for
						the part named llm and port 8080, and deploy it again.
					</p>
				)}
			</DialogContent>
		</Dialog>
	);
};

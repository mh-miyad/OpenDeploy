import { Loader2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { SwitchRow } from "~/components/shared/switch-row";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";
import type { Agent, Installed } from "./types";

const MAX_KNOWLEDGE = 4000;

const Field = ({
	id,
	label,
	hint,
	children,
}: {
	id: string;
	label: string;
	hint?: ReactNode;
	children: ReactNode;
}) => (
	<div className="flex flex-col gap-2">
		<Label htmlFor={id}>{label}</Label>
		{children}
		{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
	</div>
);

interface Props {
	/** The one to change, "new", or none while the dialog is closed. */
	agent: Agent | "new" | null;
	installed: Installed[];
	onClose: () => void;
	onSaved: () => void;
}

export const AgentDialog = ({
	agent,
	installed,
	onClose,
	onSaved,
}: Props) => {
	const [form, setForm] = useState({
		name: "",
		composeId: "",
		instructions: "",
		greeting: "",
		color: "#2563eb",
		sites: "",
		speech: false,
		enabled: true,
	});
	const change = (part: Partial<typeof form>) =>
		setForm((old) => ({ ...old, ...part }));

	useEffect(() => {
		if (!agent) return;
		const first = installed[0]?.composeId ?? "";
		setForm(
			agent === "new"
				? {
						name: "",
						composeId: first,
						instructions: "",
						greeting: "Hello! How can I help you?",
						color: "#2563eb",
						sites: "",
						speech: false,
						enabled: true,
					}
				: {
						...agent,
						composeId: agent.composeId ?? first,
						sites: agent.sites.join("\n"),
					},
		);
		// The list of models is fetched again while the dialog is open, which must not reset it.
		// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	}, [agent]);

	const save = api.agents.save.useMutation({
		onSuccess: () => {
			toast.success("Agent saved");
			onSaved();
		},
		onError: (e: { message: string }) =>
			toast.error("The agent could not be saved", {
				description: e.message,
			}),
	});

	const hasVoice = installed.some(
		({ composeId, voice }) => composeId === form.composeId && voice,
	);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		save.mutate({
			...form,
			agentId:
				agent && agent !== "new" ? agent.agentId : "",
			speech: form.speech && hasVoice,
			sites: form.sites.split(/[\n,]/).map((site) => site.trim()),
		});
	};
	const length = [...form.instructions].length;

	return (
		<Dialog open={!!agent} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>
						{agent === "new" ? "New agent" : "Edit agent"}
					</DialogTitle>
					<DialogDescription>
						It answers visitors in their own language, from what you write here.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} className="flex flex-col gap-4">
					<div className="flex flex-col gap-4 sm:flex-row">
						<div className="flex-1">
							<Field id="agent-name" label="Name">
								<Input
									id="agent-name"
									required
									value={form.name}
									onChange={(e) => change({ name: e.target.value })}
									placeholder="Shop helper"
								/>
							</Field>
						</div>
						<div className="flex-1">
							<Field id="agent-model" label="Model">
								<Select
									value={form.composeId}
									onValueChange={(composeId) => change({ composeId })}
								>
									<SelectTrigger id="agent-model" className="w-full">
										<SelectValue placeholder="Choose" />
									</SelectTrigger>
									<SelectContent>
										{installed.map(({ composeId, name, server }) => (
											<SelectItem key={composeId} value={composeId}>
												{name}, {server}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						</div>
					</div>
					<Field
						id="agent-knowledge"
						label="What it knows"
						hint={
							<span className={length > MAX_KNOWLEDGE ? "text-destructive" : ""}>
								{length} of {MAX_KNOWLEDGE} characters. Write facts, one per
								line. Do not enter secrets, because visitors can ask for
								everything in here.
							</span>
						}
					>
						<Textarea
							id="agent-knowledge"
							rows={9}
							value={form.instructions}
							onChange={(e) => change({ instructions: e.target.value })}
							placeholder={
								"We sell handmade shoes in Dhaka.\nOpen every day except Friday, 9:00 to 20:00.\nDelivery inside Dhaka costs 60 taka and takes one day."
							}
						/>
					</Field>
					<Field
						id="agent-sites"
						label="Websites"
						hint="One address per line. The agent answers only there."
					>
						<Textarea
							id="agent-sites"
							rows={2}
							value={form.sites}
							onChange={(e) => change({ sites: e.target.value })}
							placeholder="https://example.com"
						/>
					</Field>
					<div className="flex flex-col gap-4 sm:flex-row">
						<div className="flex-1">
							<Field id="agent-greeting" label="Greeting">
								<Input
									id="agent-greeting"
									maxLength={300}
									value={form.greeting}
									onChange={(e) => change({ greeting: e.target.value })}
								/>
							</Field>
						</div>
						<Field id="agent-color" label="Color">
							<Input
								id="agent-color"
								type="color"
								className="w-20 p-1"
								value={form.color}
								onChange={(e) => change({ color: e.target.value })}
							/>
						</Field>
					</div>
					<div className="divide-y rounded-lg border">
						<SwitchRow
							label="Answer visitors"
							description="Turned off, the chat button disappears from your websites."
							checked={form.enabled}
							onCheckedChange={(enabled) => change({ enabled })}
						/>
						{hasVoice && (
							<SwitchRow
								label="Read answers aloud"
								description="Shows a button under every answer. Visitors start it themselves."
								checked={form.speech}
								onCheckedChange={(speech) => change({ speech })}
							/>
						)}
					</div>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={save.isPending || length > MAX_KNOWLEDGE}
						>
							{save.isPending && <Loader2 className="size-4 animate-spin" />}
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
};

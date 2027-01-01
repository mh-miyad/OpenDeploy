import { BadgeCheck, Scale } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type CompanyLicense, WEBSITE } from "~/components/shared/credit";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";

const TERMS = `${WEBSITE}/docs/license/`;

const day = (date: string) =>
	new Date(`${date}T00:00:00`).toLocaleDateString("en", { dateStyle: "long" });

const describe = ({ servers, until, ended }: CompanyLicense) => {
	if (ended)
		return `This license ended on ${day(until)}. OpenDeploy keeps running, and the AGPL applies again.`;
	const size = servers
		? `${servers} ${servers === 1 ? "server" : "servers"}`
		: "Any number of servers";
	return `${size}, until ${day(until)}.`;
};

export const LicenseKeySettings = () => {
	const [key, setKey] = useState("");
	const utils = api.useUtils();
	const { data } = api.license.state.useQuery();
	const license = data as CompanyLicense | null | undefined;
	const save = api.license.save.useMutation({
		onSuccess: (saved: CompanyLicense) => {
			utils.license.state.setData(undefined, saved);
			setKey("");
			toast.success(`Licensed to ${saved.company}`);
		},
		onError: (error: { message: string }) =>
			toast.error("The key was not added", { description: error.message }),
	});
	const remove = api.license.remove.useMutation({
		onSuccess: () => {
			utils.license.state.setData(undefined, null);
			toast.success("The license key was removed");
		},
		onError: (error: { message: string }) =>
			toast.error("The key was not removed", { description: error.message }),
	});
	const Icon = license ? BadgeCheck : Scale;

	return (
		<div className="flex max-w-3xl flex-col gap-8">
			<section className="flex flex-wrap items-start gap-4 rounded-xl border border-border p-5">
				<div className="flex size-10 flex-none items-center justify-center rounded-lg bg-muted">
					<Icon className="size-5 text-muted-foreground" />
				</div>
				<div className="min-w-0 flex-1 basis-72 space-y-1">
					<h2 className="text-sm font-medium break-words">
						{license
							? `Licensed to ${license.company}`
							: "Free and open source, under the AGPL"}
					</h2>
					<p className="text-sm text-muted-foreground">
						{license
							? describe(license)
							: "Every feature is included, for everyone. If you change OpenDeploy and let others use it, you share your changes and keep the credit to XiomTech."}
					</p>
				</div>
				{license && (
					<DialogAction
						title="Remove the license key?"
						description="The AGPL then applies to this panel again. You can add the key again at any time."
						type="destructive"
						onClick={async () => {
							await remove.mutateAsync(undefined).catch(() => {});
						}}
					>
						<Button size="sm" variant="outline" isLoading={remove.isPending}>
							Remove
						</Button>
					</DialogAction>
				)}
			</section>

			<form
				className="flex flex-col gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					save.mutate({ key });
				}}
			>
				<label htmlFor="license-key" className="text-sm font-medium">
					Company license key
				</label>
				<p className="text-sm text-muted-foreground">
					With a paid license your company can change OpenDeploy without
					publishing the code, and put its own name on it. The key is checked on
					this server and is not sent anywhere.
				</p>
				<Textarea
					id="license-key"
					value={key}
					onChange={(event) => setKey(event.target.value)}
					placeholder="OD1…"
					rows={4}
					spellCheck={false}
					autoComplete="off"
					className="font-mono text-xs break-all"
				/>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" disabled={!key.trim()} isLoading={save.isPending}>
						Add license key
					</Button>
					<Button type="button" variant="outline" asChild>
						<a href={TERMS} target="_blank" rel="noreferrer">
							Get a license
						</a>
					</Button>
				</div>
			</form>
		</div>
	);
};

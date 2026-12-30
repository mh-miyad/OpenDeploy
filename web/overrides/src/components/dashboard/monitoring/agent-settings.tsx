import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { NumberInput } from "~/components/ui/input";
import { useMonitoring } from "./use-monitoring";

const percent = z.coerce.number().int().min(0).max(100);
const schema = z.object({ cpu: percent, memory: percent, disk: percent });
type FormInput = z.input<typeof schema>;
type FormValues = z.output<typeof schema>;

const FIELDS = [
	["cpu", "CPU"],
	["memory", "Memory"],
	["disk", "Disk"],
] as const;

interface Props {
	serverId?: string;
}

export const AgentSettings = ({ serverId }: Props) => {
	const [open, setOpen] = useState(false);
	const { limits, save, isPending } = useMonitoring(serverId, open);
	const form = useForm<FormInput, unknown, FormValues>({
		resolver: zodResolver(schema),
		defaultValues: { cpu: 0, memory: 0, disk: 0 },
	});

	useEffect(() => {
		if (limits) form.reset(limits);
	}, [limits, form]);

	const onSubmit = async (values: FormValues) => {
		try {
			await save(values);
			toast.success("Limits saved");
			setOpen(false);
		} catch (error) {
			toast.error("Error saving the limits", {
				description: error instanceof Error ? error.message : undefined,
			});
		}
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline" size="icon" aria-label="Monitoring settings">
					<Settings2 className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Monitoring settings</DialogTitle>
					<DialogDescription>
						You get a notification when the server stays above one of these
						percentages. 0 turns a warning off.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						id="agent-settings-form"
						onSubmit={form.handleSubmit(onSubmit)}
						className="grid gap-4 sm:grid-cols-3"
					>
						{FIELDS.map(([name, label]) => (
							<FormField
								key={name}
								control={form.control}
								name={name}
								render={({ field }) => (
									<FormItem>
										<FormLabel>{label} (%)</FormLabel>
										<FormControl>
											<NumberInput {...field} value={field.value as number} />
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
						))}
					</form>
				</Form>
				<DialogFooter>
					<Button
						type="submit"
						form="agent-settings-form"
						isLoading={isPending}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

import { Activity, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { useMonitoring } from "./use-monitoring";

interface Props {
	serverId?: string;
	variant?: "default" | "outline";
	label?: string;
}

export const RedeployAgentButton = ({
	serverId,
	variant = "default",
	label,
}: Props) => {
	const { limits, save, isPending } = useMonitoring(serverId);
	const Icon = label ? Activity : RefreshCw;

	const measure = async () => {
		try {
			await save(limits ?? { cpu: 0, memory: 0, disk: 0 });
			toast.success("Monitoring is on", {
				description: "A new measurement arrives every minute.",
			});
		} catch (error) {
			toast.error("The server could not be measured", {
				description: error instanceof Error ? error.message : undefined,
			});
		}
	};

	return (
		<Button variant={variant} onClick={measure} isLoading={isPending}>
			{!isPending && <Icon className="size-4" />}
			{label ?? "Measure now"}
		</Button>
	);
};

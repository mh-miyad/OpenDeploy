import { McpCard } from "~/components/dashboard/settings/mcp/mcp-card";
import { ProfileSection as Section } from "~/components/dashboard/settings/sections/profile-section";

export function ProfileSection() {
	return (
		<div className="flex flex-col">
			<Section />
			<McpCard />
		</div>
	);
}

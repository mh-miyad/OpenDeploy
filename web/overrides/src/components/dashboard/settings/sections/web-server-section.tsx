import { MoveFromDokploy } from "~/components/dashboard/dokploy/move-from-dokploy";
import { WebServerSection as Section } from "~/components/dashboard/settings/sections/web-server-section";

export function WebServerSection() {
	return (
		<>
			<MoveFromDokploy permanent />
			<Section />
		</>
	);
}

import { MoveFromDokploy } from "~/components/dashboard/dokploy/move-from-dokploy";
import { DashboardHome as Home } from "~/components/dashboard/projects/dashboard-home";

export const DashboardHome = () => (
	<>
		<div className="px-4 pt-4 empty:hidden">
			<MoveFromDokploy />
		</div>
		<Home />
	</>
);

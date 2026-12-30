import { MoveFromDokploy } from "~/components/dashboard/dokploy/move-from-dokploy";
import { ProjectsHome as Projects } from "~/components/dashboard/projects/projects-home";

export const ProjectsHome = () => (
	<>
		<div className="px-4 pt-4 empty:hidden">
			<MoveFromDokploy />
		</div>
		<Projects />
	</>
);

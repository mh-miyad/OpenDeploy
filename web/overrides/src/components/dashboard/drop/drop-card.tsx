import { FolderUp } from "lucide-react";
import { StackedCard } from "~/components/shared/stacked-card";
import { api } from "~/utils/api";
import { DropDeploy } from "./drop-deploy";

export const DropCard = () => {
	const { data: permissions } = api.user.getPermissions.useQuery();
	if (!permissions?.service.create) return null;
	return (
		<StackedCard title="Drop to deploy" icon={FolderUp}>
			<DropDeploy />
		</StackedCard>
	);
};

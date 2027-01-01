import { FolderUp } from "lucide-react";
import { StackedCard } from "~/components/shared/stacked-card";
import { api } from "~/utils/api";
import { DropDeploy } from "./drop-deploy";

/** For an application whose files came from a computer, where others get a push to Git. */
export const NewVersion = ({ applicationId }: { applicationId: string }) => {
	const { data: app } = api.application.one.useQuery({ applicationId });
	const { data: permissions } = api.user.getPermissions.useQuery();
	if (app?.sourceType !== "drop" || !permissions?.service.create) return null;
	return (
		<StackedCard title="New version" icon={FolderUp}>
			<DropDeploy
				key={applicationId}
				application={{ applicationId, name: app.name }}
				isInside
			/>
		</StackedCard>
	);
};

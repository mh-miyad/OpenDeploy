import { useState } from "react";
import { DropDeploy } from "~/components/dashboard/drop/drop-deploy";
import { CancelSourceButton } from "~/components/shared/source-picker";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

export const SaveDragNDrop = ({ applicationId }: { applicationId: string }) => {
	const { data } = api.application.one.useQuery({ applicationId });
	const [typed, setTyped] = useState<string>();
	const buildPath = typed ?? data?.dropBuildPath ?? "";

	if (!data) return null;
	return (
		<div className="flex flex-col gap-4">
			<DropDeploy
				application={{ applicationId, name: data.name }}
				buildPath={buildPath}
			/>
			<div className="flex flex-col gap-2">
				<Label htmlFor="drop-build-path">Build path</Label>
				<Input
					id="drop-build-path"
					placeholder="/"
					value={buildPath}
					onChange={(e) => setTyped(e.target.value)}
				/>
				<p className="text-xs text-muted-foreground">
					Only for a project in a subfolder. Otherwise leave it empty.
				</p>
			</div>
			<div className="flex justify-end">
				<CancelSourceButton />
			</div>
		</div>
	);
};

import { useNavigate } from "@tanstack/react-router";
import { GlassButton } from "~/components/shared/glass-button";
import { api } from "~/utils/api";
import { modelsPage } from "./models-link";

export const DeployModelButton = () => {
	const navigate = useNavigate();
	const { data: permissions } = api.user.getPermissions.useQuery();
	if (!permissions?.organization.update) return null;
	return (
		<GlassButton onClick={() => navigate(modelsPage(true))}>
			Deploy AI model
		</GlassButton>
	);
};

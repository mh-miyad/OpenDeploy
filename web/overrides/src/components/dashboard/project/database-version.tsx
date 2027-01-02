import { FormControl, FormItem, FormLabel } from "~/components/ui/form";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";

/** Tags of the official images that get updates within their version. */
const VERSIONS: Record<string, { standard: string; all: string[] }> = {
	postgres: { standard: "18", all: ["19", "18", "17", "16", "15", "14"] },
	mysql: { standard: "8", all: ["26", "9", "8", "8.0"] },
	mariadb: { standard: "11", all: ["13", "12", "11", "10.11", "10.6"] },
	mongo: { standard: "8", all: ["9", "8", "7"] },
	redis: { standard: "8", all: ["8", "7", "6"] },
	libsql: {
		standard: "v0.24.32",
		all: ["v0.24.32", "v0.24.31", "v0.24.30"],
	},
};

const imageOf = (type: string, version: string) =>
	type === "libsql"
		? `ghcr.io/tursodatabase/libsql-server:${version}`
		: `${type}:${version}`;

/** Writes the image of the chosen version. Any other image can still be typed under "Docker image". */
export const DatabaseVersion = ({
	type,
	image,
	onChange,
}: {
	type: string;
	image: string;
	onChange: (image: string) => void;
}) => {
	const versions = VERSIONS[type];
	if (!versions) return null;
	const known = versions.all.find((v) => image === imageOf(type, v));
	return (
		<FormItem>
			<FormLabel>Version</FormLabel>
			<Select
				value={image ? (known ?? "") : versions.standard}
				onValueChange={(version) => version && onChange(imageOf(type, version))}
			>
				<FormControl>
					<SelectTrigger className="w-full">
						<SelectValue placeholder="From the Docker image below" />
					</SelectTrigger>
				</FormControl>
				<SelectContent>
					{versions.all.map((version) => (
						<SelectItem key={version} value={version}>
							{version}
							{version === versions.standard && " (recommended)"}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</FormItem>
	);
};

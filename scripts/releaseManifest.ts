import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PROTOCOL_CURRENT, PROTOCOL_MAX_SUPPORTED, PROTOCOL_MIN_SUPPORTED } from "../packages/protocol/src/index";

export interface ReleaseArtifactInput {
	platform: "windows" | "macos";
	arch: "x64" | "arm64";
	file: string;
}

export function createReleaseManifest(version: string, baseUrl: string, artifacts: ReleaseArtifactInput[]) {
	if (!/^\d+(?:\.\d+){1,3}$/.test(version)) throw new Error(`Invalid release version: ${version}`);
	const normalizedBase = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
	const seen = new Set<string>();
	const outputArtifacts = artifacts.map(artifact => {
		const key = `${artifact.platform}-${artifact.arch}`;
		if (seen.has(key)) throw new Error(`Duplicate release artifact: ${key}`);
		seen.add(key);
		const stat = fs.statSync(artifact.file);
		if (!stat.isFile() || stat.size === 0) throw new Error(`Release artifact is empty: ${artifact.file}`);
		const name = path.basename(artifact.file);
		return {
			platform: artifact.platform,
			arch: artifact.arch,
			url: new URL(encodeURIComponent(name), normalizedBase).href,
			size: stat.size,
			sha256: createHash("sha256").update(fs.readFileSync(artifact.file)).digest("hex"),
		};
	});
	return {
		version,
		protocol: { current: PROTOCOL_CURRENT, min: PROTOCOL_MIN_SUPPORTED, max: PROTOCOL_MAX_SUPPORTED },
		artifacts: outputArtifacts,
	};
}

function parseArtifact(value: string): ReleaseArtifactInput {
	const [platform, arch, ...fileParts] = value.split(":");
	if ((platform !== "windows" && platform !== "macos") || (arch !== "x64" && arch !== "arm64") || fileParts.length === 0) {
		throw new Error(`Invalid artifact descriptor: ${value}`);
	}
	return { platform, arch, file: fileParts.join(":") };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [version, baseUrl, output, ...descriptors] = process.argv.slice(2);
	if (!version || !baseUrl || !output || descriptors.length === 0) {
		throw new Error("Usage: releaseManifest <version> <base-url> <output> <platform:arch:file>...");
	}
	const manifest = createReleaseManifest(version, baseUrl, descriptors.map(parseArtifact));
	fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
}

import fs from "node:fs";
import path from "node:path";

const MARKER = ".noname-user-data-migrated-v1";

function countEntries(root: string): number {
	if (!fs.existsSync(root)) return 0;
	let count = 0;
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		count++;
		if (entry.isDirectory()) count += countEntries(path.join(root, entry.name));
	}
	return count;
}

function verifyCopied(source: string, target: string): boolean {
	for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
		const sourcePath = path.join(source, entry.name);
		const targetPath = path.join(target, entry.name);
		if (!fs.existsSync(targetPath)) return false;
		if (entry.isDirectory()) {
			if (!fs.statSync(targetPath).isDirectory() || !verifyCopied(sourcePath, targetPath)) return false;
		} else if (!fs.statSync(targetPath).isFile() || !fs.readFileSync(sourcePath).equals(fs.readFileSync(targetPath))) {
			return false;
		}
	}
	return true;
}

/** Copy old portable user data through a verified staging directory. The source remains read-only. */
export function migrateLegacyUserData(legacyDirectory: string, userDataDirectory: string): { migrated: boolean; reason?: string } {
	const marker = path.join(userDataDirectory, MARKER);
	if (fs.existsSync(marker)) return { migrated: false, reason: "already-migrated" };
	if (!fs.existsSync(legacyDirectory)) return { migrated: false, reason: "no-legacy-data" };

	const staging = `${userDataDirectory}.migration-${process.pid}`;
	const markerTemp = `${marker}.tmp`;
	try {
		fs.rmSync(staging, { recursive: true, force: true });
		fs.mkdirSync(path.dirname(staging), { recursive: true });
		fs.cpSync(legacyDirectory, staging, { recursive: true, errorOnExist: true, force: false });
		if (countEntries(staging) !== countEntries(legacyDirectory)) throw new Error("Legacy data verification failed");
		fs.mkdirSync(userDataDirectory, { recursive: true });
		fs.cpSync(staging, userDataDirectory, { recursive: true, force: false, errorOnExist: false });
		if (!verifyCopied(staging, userDataDirectory)) throw new Error("Migrated user data conflicts with existing data");
		fs.writeFileSync(markerTemp, JSON.stringify({ migratedAt: new Date().toISOString(), source: legacyDirectory }));
		fs.renameSync(markerTemp, marker);
		fs.rmSync(staging, { recursive: true, force: true });
		return { migrated: true };
	} catch (error) {
		fs.rmSync(staging, { recursive: true, force: true });
		fs.rmSync(markerTemp, { force: true });
		return { migrated: false, reason: error instanceof Error ? error.message : "migration-failed" };
	}
}

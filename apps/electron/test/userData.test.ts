import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, test } from "node:test";
import { migrateLegacyUserData } from "../app/userData";

const temporaryDirectories: string[] = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function fixture() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "noname-migration-"));
	temporaryDirectories.push(root);
	const legacy = path.join(root, "legacy");
	const target = path.join(root, "target");
	fs.mkdirSync(path.join(legacy, "config"), { recursive: true });
	fs.writeFileSync(path.join(legacy, "config", "settings.json"), '{"volume":8}');
	return { legacy, target };
}

describe("desktop user-data migration", () => {
	test("copies through staging, writes a completion marker and remains idempotent", () => {
		const { legacy, target } = fixture();
		assert.deepEqual(migrateLegacyUserData(legacy, target), { migrated: true });
		assert.equal(fs.readFileSync(path.join(target, "config", "settings.json"), "utf8"), '{"volume":8}');
		assert.deepEqual(migrateLegacyUserData(legacy, target), { migrated: false, reason: "already-migrated" });
	});

	test("does not mark completion when existing data conflicts", () => {
		const { legacy, target } = fixture();
		fs.mkdirSync(path.join(target, "config"), { recursive: true });
		fs.writeFileSync(path.join(target, "config", "settings.json"), '{"volume":1}');
		const result = migrateLegacyUserData(legacy, target);
		assert.equal(result.migrated, false);
		assert.match(result.reason ?? "", /conflicts/);
		assert.equal(fs.readFileSync(path.join(legacy, "config", "settings.json"), "utf8"), '{"volume":8}');
	});
});


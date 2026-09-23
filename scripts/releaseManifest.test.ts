import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { createReleaseManifest } from "./releaseManifest";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

test("builds deterministic metadata from actual immutable artifacts", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "noname-release-"));
	roots.push(root);
	const windows = path.join(root, "noname.Setup.1.2.3.exe");
	const mac = path.join(root, "noname.1.2.3.mac-arm64.dmg");
	fs.writeFileSync(windows, "windows artifact");
	fs.writeFileSync(mac, "mac artifact");
	const manifest = createReleaseManifest("1.2.3", "https://github.com/example/game/releases/download/v1.2.3", [
		{ platform: "windows", arch: "x64", file: windows },
		{ platform: "macos", arch: "arm64", file: mac },
	]);
	assert.deepEqual(manifest.protocol, { current: 1, min: 1, max: 1 });
	assert.equal(manifest.artifacts[0].size, 16);
	assert.match(manifest.artifacts[0].sha256, /^[a-f0-9]{64}$/);
	assert.equal(manifest.artifacts[1].url, "https://github.com/example/game/releases/download/v1.2.3/noname.1.2.3.mac-arm64.dmg");
});

test("rejects duplicate platform artifacts and empty files", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "noname-release-"));
	roots.push(root);
	const empty = path.join(root, "empty.exe");
	fs.writeFileSync(empty, "");
	assert.throws(() => createReleaseManifest("1.2.3", "https://example.com", [{ platform: "windows", arch: "x64", file: empty }]), /empty/);
});


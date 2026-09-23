import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, parseReleaseManifest } from "../noname/util/version-check.js";

test("compares numeric release versions without lexical mistakes", () => {
	assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
	assert.equal(compareVersions("1.2", "1.2.0"), 0);
	assert.equal(compareVersions("1.2.0", "2.0.0"), -1);
});

test("accepts complete protocol metadata and rejects malformed manifests", () => {
	assert.deepEqual(parseReleaseManifest({ version: "1.2.3", protocol: { current: 1, min: 1, max: 1 } }), {
		version: "1.2.3",
		protocol: { current: 1, min: 1, max: 1 },
	});
	assert.equal(parseReleaseManifest({ version: "latest", protocol: { current: 1, min: 1, max: 1 } }), null);
	assert.equal(parseReleaseManifest({ version: "1.2.3", protocol: { current: 1, min: 2, max: 1 } }), null);
});


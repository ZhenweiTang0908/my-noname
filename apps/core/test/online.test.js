import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	createOnlineInvite,
	defaultOnlineServer,
	normalizeOnlineServer,
	parseLegacyOnlineInvite,
	parseOnlineInvite,
} from "../noname/util/online.js";

describe("online endpoint and invitation utilities", () => {
	test("uses same-origin secure WebSocket for deployed web clients", () => {
		assert.equal(defaultOnlineServer({ origin: "https://play.example.com", protocol: "https:" }), "wss://play.example.com/ws");
	});

	test("normalizes manual HTTP, WebSocket, domain and path inputs", () => {
		assert.equal(normalizeOnlineServer("https://play.example.com"), "wss://play.example.com/ws");
		assert.equal(normalizeOnlineServer("play.example.com"), "wss://play.example.com/ws");
		assert.equal(normalizeOnlineServer("ws://127.0.0.1:8082/custom"), "ws://127.0.0.1:8082/custom");
	});

	test("generates and parses an invitation without credentials", () => {
		const invite = createOnlineInvite("https://play.example.com/something", "room_42", 1);
		assert.equal(invite, "https://play.example.com/?join=room_42&protocol=1");
		assert.deepEqual(parseOnlineInvite(invite), {
			inviteUrl: invite,
			siteUrl: "https://play.example.com",
			serverUrl: "wss://play.example.com/ws",
			roomId: "room_42",
			protocol: 1,
			requiresPassword: true,
		});
		assert.equal(/password|token|credential/i.test(invite), false);
	});

	test("rejects invalid schemes, room IDs and secret-bearing links", () => {
		assert.equal(parseOnlineInvite("javascript:alert(1)"), null);
		assert.equal(parseOnlineInvite("https://play.example.com/?join=bad%20room"), null);
		assert.equal(parseOnlineInvite("https://play.example.com/?join=room1&token=secret"), null);
	});

	test("supports the legacy clipboard format for one release", () => {
		assert.deepEqual(parseLegacyOnlineInvite("玩家邀请你加入123房间\n联机地址:wss://old.example/ws"), {
			roomId: "123",
			serverUrl: "wss://old.example/ws",
		});
	});
});


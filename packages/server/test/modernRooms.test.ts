import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ModernRoomService, type ModernRoomClient } from "../src/server/modernRooms";

const owner: ModernRoomClient = { connectionId: "owner", ip: "127.0.0.1" };
const player: ModernRoomClient = { connectionId: "player", ip: "127.0.0.2" };

describe("server-authoritative modern rooms", () => {
	test("stores only password metadata in snapshots and checks the password", async () => {
		const rooms = new ModernRoomService();
		const created = await rooms.create(owner, { roomId: "friends", nickname: "房主", password: " secret ", config: {} });
		assert.equal(created.snapshot?.requiresPassword, true);
		assert.equal(JSON.stringify(created).includes("secret"), false);

		const denied = await rooms.join(player, { roomId: "friends", nickname: "玩家", password: "wrong" });
		assert.equal(denied.error?.code, "authentication_failed");
		const joined = await rooms.join(player, { roomId: "friends", nickname: "玩家", password: "secret" });
		assert.ok(joined.seatId);
		assert.equal(joined.snapshot?.seats.length, 2);
	});

	test("closes a connection after five password failures without room disclosure", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "locked", nickname: "owner", password: "secret" });
		for (let attempt = 1; attempt <= 5; attempt++) {
			const result = await rooms.join(player, { roomId: "locked", nickname: "player", password: "wrong" });
			assert.equal(result.error?.code, "authentication_failed");
			assert.equal(result.closeConnection, attempt === 5);
			assert.equal(result.snapshot, undefined);
		}
	});

	test("makes join and ready updates idempotent and owner always ready", async () => {
		const rooms = new ModernRoomService();
		const created = await rooms.create(owner, { roomId: "ready", nickname: "owner" });
		const first = await rooms.join(player, { roomId: "ready", nickname: "player" });
		const second = await rooms.join(player, { roomId: "ready", nickname: "player" });
		assert.equal(first.seatId, second.seatId);
		assert.equal(second.snapshot?.seats.length, 2);
		assert.equal(rooms.setReady(owner, false).snapshot?.seats.find(seat => seat.seatId === created.seatId)?.ready, true);
		assert.equal(rooms.setReady(player, true).snapshot?.seats.find(seat => seat.seatId === first.seatId)?.ready, true);
	});

	test("resets non-owner readiness only for game-rule configuration changes", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "config", nickname: "owner" });
		await rooms.join(player, { roomId: "config", nickname: "player" });
		rooms.setReady(player, true);
		let result = rooms.updateConfig(owner, { config: { mode: "identity", observe: false } });
		assert.equal(result.snapshot?.seats.find(seat => seat.nickname === "player")?.ready, false);
		rooms.setReady(player, true);
		result = rooms.updateConfig(owner, { config: { mode: "identity", observe: true } });
		assert.equal(result.snapshot?.seats.find(seat => seat.nickname === "player")?.ready, true);
		result = rooms.updateConfig(owner, { config: { mode: "identity", observe: true, choose_timeout: 30 } });
		assert.equal(result.snapshot?.seats.find(seat => seat.nickname === "player")?.ready, true);
		rooms.setReady(player, true);
		result = rooms.updateConfig(owner, { config: { mode: "identity", observe: true, choose_timeout: 30, characterPack: ["standard"] } });
		assert.equal(result.snapshot?.seats.find(seat => seat.nickname === "player")?.ready, false);
	});

	test("uses prepare/commit and validates one-to-one authoritative seat bindings", async () => {
		const rooms = new ModernRoomService();
		const created = await rooms.create(owner, { roomId: "start", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "start", nickname: "player" });
		assert.equal(rooms.prepareStart(owner, "start-1").error?.code, "invalid_state");
		rooms.setReady(player, true);
		assert.equal(rooms.prepareStart(owner, "start-1").snapshot?.state, "start-pending");
		assert.equal(
			rooms.commitStart(owner, { operationId: "start-1", seatBindings: { [created.seatId!]: "p1" } }).error?.code,
			"invalid_message"
		);
		const committed = rooms.commitStart(owner, {
			operationId: "start-1",
			seatBindings: { [created.seatId!]: "p1", [joined.seatId!]: "p2" },
		});
		assert.equal(committed.snapshot?.state, "playing");
		assert.deepEqual(rooms.commitStart(owner, { operationId: "start-1", seatBindings: {} }).snapshot, committed.snapshot);
		assert.equal(rooms.setReady(player, false).error?.code, "invalid_state");
	});

	test("times out pending start and closes a room when its owner disconnects", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "lifecycle", nickname: "owner" });
		await rooms.join(player, { roomId: "lifecycle", nickname: "player" });
		rooms.setReady(player, true);
		rooms.prepareStart(owner, "old", 1_000);
		assert.equal(rooms.prepareStart(owner, "new", 20_000).snapshot?.state, "start-pending");
		const closed = rooms.disconnect(owner.connectionId);
		assert.equal(closed?.state, "closed");

		// 房主离开后必须释放房间号与座位绑定，否则同一玩家的房间号会被永久占用。
		rooms.discard(closed!.roomId);
		assert.ok((await rooms.create(owner, { roomId: "lifecycle", nickname: "owner" })).seatId);
		assert.ok((await rooms.create(player, { roomId: "another", nickname: "player" })).seatId);
	});

	test("rotates scoped recovery credentials and replaces an older connection", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "recover", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "recover", nickname: "player" });
		assert.ok(joined.recoveryToken);
		assert.equal(JSON.stringify(joined.snapshot).includes(joined.recoveryToken!), false);
		rooms.disconnect(player.connectionId);

		const reconnected = { connectionId: "player-new", ip: "127.0.0.3" };
		const recovered = rooms.recover(reconnected, { roomId: "recover", recoveryToken: joined.recoveryToken });
		assert.equal(recovered.seatId, joined.seatId);
		assert.ok(recovered.recoveryToken);
		assert.notEqual(recovered.recoveryToken, joined.recoveryToken);
		assert.equal(rooms.recover({ connectionId: "attacker", ip: "127.0.0.4" }, { roomId: "recover", recoveryToken: joined.recoveryToken }).error?.code, "authentication_failed");

		const newest = rooms.recover({ connectionId: "player-newest", ip: "127.0.0.5" }, {
			roomId: "recover",
			recoveryToken: recovered.recoveryToken,
		});
		assert.equal(newest.replacedConnectionId, reconnected.connectionId);
	});

	test("rotates every seated recovery credential when start commits", async () => {
		const rooms = new ModernRoomService();
		const created = await rooms.create(owner, { roomId: "rotate", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "rotate", nickname: "player" });
		rooms.setReady(player, true);
		rooms.prepareStart(owner, "rotate-start");
		const committed = rooms.commitStart(owner, {
			operationId: "rotate-start",
			seatBindings: { [created.seatId!]: "owner-player", [joined.seatId!]: "remote-player" },
		});
		assert.equal(committed.rotatedCredentials?.length, 2);
		assert.equal(rooms.recover({ connectionId: "old-token", ip: "127.0.0.6" }, { roomId: "rotate", recoveryToken: joined.recoveryToken }).error?.code, "authentication_failed");
		const replay = rooms.commitStart(owner, { operationId: "rotate-start", seatBindings: {} });
		assert.deepEqual(replay.rotatedCredentials, committed.rotatedCredentials);
	});

	test("releases disconnected waiting seats after the 60 second grace period", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "lease", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "lease", nickname: "player" });
		rooms.disconnect(player.connectionId);
		assert.equal(rooms.expireDisconnected(Date.now() + 59_000).length, 0);
		const expired = rooms.expireDisconnected(Date.now() + 61_000);
		assert.equal(expired.length, 1);
		assert.equal(expired[0].seats.some(seat => seat.seatId === joined.seatId), false);
	});

	test("keeps a recovered seat pending until the host confirms the sync", async () => {
		const rooms = new ModernRoomService();
		const created = await rooms.create(owner, { roomId: "sync", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "sync", nickname: "player" });
		rooms.disconnect(player.connectionId);
		const reconnected = { connectionId: "player-again", ip: "127.0.0.7" };
		const recovered = rooms.recover(reconnected, { roomId: "sync", recoveryToken: joined.recoveryToken });
		assert.equal(recovered.pendingSync, true);
		assert.equal(recovered.snapshot?.seats.find(seat => seat.seatId === joined.seatId)?.resumePending, true);

		const confirmed = rooms.confirmResume(owner, joined.seatId);
		assert.equal(confirmed.snapshot?.seats.find(seat => seat.seatId === joined.seatId)?.resumePending, false);
		assert.equal(confirmed.rotatedCredentials?.[0].connectionId, "player-again");
		assert.equal(rooms.confirmResume(reconnected, joined.seatId).error?.code, "permission_denied");
		assert.equal(rooms.confirmResume(owner, created.seatId!).snapshot?.seats.length, 2);
	});

	test("returns a seat to AI control when the host never confirms the sync", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "stalled", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "stalled", nickname: "player" });
		rooms.disconnect(player.connectionId);
		rooms.recover({ connectionId: "stalled-client", ip: "127.0.0.8" }, { roomId: "stalled", recoveryToken: joined.recoveryToken });
		assert.equal(rooms.expireDisconnected(Date.now() + 14_000).length, 0);
		const stalled = rooms.expireDisconnected(Date.now() + 16_000);
		assert.equal(stalled.length, 1);
		const seat = stalled[0].seats.find(candidate => candidate.seatId === joined.seatId);
		assert.equal(seat?.connected, false);
		assert.equal(seat?.ready, false);
		assert.equal(seat?.resumePending, false);
	});

	test("lets the owner remove a seat and revoke its recovery credential", async () => {
		const rooms = new ModernRoomService();
		await rooms.create(owner, { roomId: "kick", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "kick", nickname: "player" });
		const removed = rooms.kick(owner, joined.seatId);
		assert.equal(removed.kickedConnectionId, player.connectionId);
		assert.equal(removed.snapshot?.seats.length, 1);
		assert.equal(rooms.recover({ connectionId: "kicked", ip: "127.0.0.9" }, { roomId: "kick", recoveryToken: joined.recoveryToken }).error?.code, "authentication_failed");
		assert.equal(rooms.kick(player, joined.seatId).error?.code, "permission_denied");
	});

	test("returns the bound game player id so a reconnect lands on the original seat", async () => {
		const rooms = new ModernRoomService();
		const created = await rooms.create(owner, { roomId: "identity", nickname: "owner" });
		const joined = await rooms.join(player, { roomId: "identity", nickname: "player" });
		rooms.setReady(player, true);
		rooms.prepareStart(owner, "identity-start");
		rooms.commitStart(owner, {
			operationId: "identity-start",
			seatBindings: { [created.seatId!]: "game-player-1", [joined.seatId!]: "game-player-2" },
		});
		const token = rooms.commitStart(owner, { operationId: "identity-start", seatBindings: {} }).rotatedCredentials?.find(
			credential => credential.connectionId === player.connectionId
		)?.recoveryToken;
		assert.ok(token);
		rooms.disconnect(player.connectionId);
		const recovered = rooms.recover({ connectionId: "identity-again", ip: "127.0.0.10" }, { roomId: "identity", recoveryToken: token });
		assert.equal(recovered.gamePlayerId, "game-player-2");
		assert.equal(recovered.snapshot?.seats.find(seat => seat.seatId === joined.seatId)?.nickname, "player");
	});
});

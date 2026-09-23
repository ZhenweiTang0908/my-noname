import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { PROTOCOL_CURRENT, serverEnvelope } from "@noname/protocol";
import WebSocket from "ws";
import { createServer } from "../src/server/createServer";
import type { ServerInstance, ServerLogEntry } from "../src/types";

const running: ServerInstance[] = [];
const inboxes = new WeakMap<WebSocket, { messages: string[]; waiters: Array<(value: string) => void> }>();

afterEach(async () => {
	await Promise.all(running.splice(0).map(server => server.stop()));
});

async function startServer(options: Parameters<typeof createServer>[0] = {}) {
	const logs: ServerLogEntry[] = [];
	const server = createServer({ port: 0, host: "127.0.0.1", logger: entry => logs.push(entry), ...options });
	await server.start();
	running.push(server);
	const address = server.address();
	assert.ok(address);
	return { server, logs, baseUrl: `http://127.0.0.1:${address.port}`, wsUrl: `ws://127.0.0.1:${address.port}/ws` };
}

function openSocket(url: string): Promise<WebSocket> {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		const inbox = { messages: [] as string[], waiters: [] as Array<(value: string) => void> };
		inboxes.set(socket, inbox);
		socket.on("message", data => {
			const value = data.toString();
			const waiter = inbox.waiters.shift();
			if (waiter) waiter(value);
			else inbox.messages.push(value);
		});
		socket.once("open", () => resolve(socket));
		socket.once("error", reject);
	});
}

async function nextJson(socket: WebSocket): Promise<unknown> {
	const inbox = inboxes.get(socket);
	assert.ok(inbox);
	const raw = inbox.messages.length ? inbox.messages.shift()! : await new Promise<string>(resolve => inbox.waiters.push(resolve));
	return JSON.parse(raw);
}

async function discardLegacyRoomList(socket: WebSocket) {
	const message = await nextJson(socket);
	assert.ok(Array.isArray(message));
	assert.equal(message[0], "roomlist");
}

async function modernSocket(url: string) {
	const socket = await openSocket(url);
	await discardLegacyRoomList(socket);
	socket.send(
		JSON.stringify(
			serverEnvelope("hello", {
				protocol: { current: PROTOCOL_CURRENT, min: PROTOCOL_CURRENT, max: PROTOCOL_CURRENT },
				platform: "web",
				content: { version: "1.11.6", buildHash: "integration", extensionsEnabled: false },
			})
		)
	);
	assert.equal(((await nextJson(socket)) as any).type, "welcome");
	return socket;
}

async function nextEnvelopeOfType(socket: WebSocket, type: string): Promise<any> {
	for (let count = 0; count < 10; count++) {
		const message = (await nextJson(socket)) as any;
		if (message?.type === type) return message;
	}
	assert.fail(`Did not receive ${type}`);
}

async function nextArrayOfType(socket: WebSocket, type: string): Promise<any[]> {
	for (let count = 0; count < 10; count++) {
		const message = (await nextJson(socket)) as any;
		if (Array.isArray(message) && message[0] === type) return message;
	}
	assert.fail(`Did not receive legacy relay message ${type}`);
}

describe("online server foundation", () => {
	test("reports liveness and websocket readiness", async () => {
		const { baseUrl } = await startServer();
		const live = await fetch(`${baseUrl}/health/live`);
		const ready = await fetch(`${baseUrl}/health/ready`);
		assert.equal(live.status, 200);
		assert.equal(ready.status, 200);
		assert.deepEqual(await ready.json(), { status: "ready", websocket: true });
	});

	test("accepts a compatible modern handshake and ping roundtrip", async () => {
		const { wsUrl } = await startServer();
		const socket = await openSocket(wsUrl);
		await discardLegacyRoomList(socket);
		socket.send(
			JSON.stringify(
				serverEnvelope(
					"hello",
					{
						protocol: { current: PROTOCOL_CURRENT, min: PROTOCOL_CURRENT, max: PROTOCOL_CURRENT },
						platform: "web",
						content: { version: "1.11.6", buildHash: "test-build", extensionsEnabled: false },
					},
					"hello-1"
				)
			)
		);
		const welcome = (await nextJson(socket)) as any;
		assert.equal(welcome.type, "welcome");
		assert.equal(welcome.requestId, "hello-1");
		assert.equal(welcome.payload.protocol.current, PROTOCOL_CURRENT);
		await new Promise(resolve => setTimeout(resolve, 2_050));
		assert.equal(socket.readyState, WebSocket.OPEN);

		socket.send(JSON.stringify(serverEnvelope("ping", {}, "ping-1")));
		const pong = (await nextJson(socket)) as any;
		assert.equal(pong.type, "pong");
		assert.equal(pong.requestId, "ping-1");
		socket.close();
	});

	test("rejects incompatible protocol ranges with structured details", async () => {
		const { wsUrl } = await startServer();
		const socket = await openSocket(wsUrl);
		await discardLegacyRoomList(socket);
		socket.send(
			JSON.stringify(
				serverEnvelope("hello", {
					protocol: { current: 99, min: 99, max: 99 },
					platform: "web",
					content: { version: "99.0.0", buildHash: "future", extensionsEnabled: false },
				})
			)
		);
		const response = (await nextJson(socket)) as any;
		assert.equal(response.type, "error");
		assert.equal(response.payload.code, "protocol_mismatch");
		assert.deepEqual(response.payload.details.client, { current: 99, min: 99, max: 99 });
		socket.close();
	});

	test("enforces per-IP connection capacity without exposing secrets in logs", async () => {
		const { wsUrl, logs } = await startServer({ maxConnectionsPerIp: 1 });
		const first = await openSocket(wsUrl);
		await discardLegacyRoomList(first);
		const second = await openSocket(wsUrl);
		const response = (await nextJson(second)) as any;
		assert.equal(response.type, "error");
		assert.equal(response.payload.code, "capacity_exceeded");
		assert.equal(JSON.stringify(logs).includes("password"), false);
		assert.equal(JSON.stringify(logs).includes("token"), false);
		first.close();
		second.close();
	});

	test("closes a client that exceeds the configured message rate", async () => {
		const { wsUrl } = await startServer({ maxMessagesPerWindow: 1, messageRateWindowMs: 10_000 });
		const socket = await openSocket(wsUrl);
		await discardLegacyRoomList(socket);
		socket.send(JSON.stringify(serverEnvelope("ping", {}, "before-hello")));
		const handshakeError = (await nextJson(socket)) as any;
		assert.equal(handshakeError.payload.code, "handshake_required");
		const close = new Promise<number>(resolve => socket.once("close", code => resolve(code)));
		socket.send(JSON.stringify(serverEnvelope("ping", {}, "too-many")));
		assert.equal(await close, 1008);
	});

	test("rejects payloads above the configured byte limit", async () => {
		const { wsUrl } = await startServer({ maxMessageBytes: 128 });
		const socket = await openSocket(wsUrl);
		await discardLegacyRoomList(socket);
		const close = new Promise<number>(resolve => socket.once("close", code => resolve(code)));
		socket.send(JSON.stringify({ type: "hello", payload: { padding: "x".repeat(256) } }));
		assert.equal(await close, 1009);
	});

	test("rejects room creation after reaching room capacity", async () => {
		const { wsUrl } = await startServer({ maxRooms: 1 });
		const owner = await openSocket(wsUrl);
		await discardLegacyRoomList(owner);
		owner.send(JSON.stringify(["server", "key", ["owner-key", 1]]));
		owner.send(JSON.stringify(["server", "create", "owner-key", "owner", "caocao", {}, "identity"]));
		const created = (await nextJson(owner)) as any[];
		assert.equal(created[0], "createroom");

		const second = await openSocket(wsUrl);
		await discardLegacyRoomList(second);
		second.send(JSON.stringify(["server", "key", ["second-key", 1]]));
		second.send(JSON.stringify(["server", "create", "second-key", "second", "caocao", {}, "identity"]));
		const denied = (await nextJson(second)) as any[];
		assert.deepEqual(denied, ["denied", "capacity"]);
		owner.close();
		second.close();
	});

	test("runs password, ready and two-phase start over the modern WebSocket protocol", async () => {
		const { wsUrl, logs } = await startServer();
		const owner = await modernSocket(wsUrl);
		const player = await modernSocket(wsUrl);

		owner.send(JSON.stringify(serverEnvelope("room.create", { roomId: "friends", nickname: "owner", password: "top-secret" }, "create")));
		const created = await nextEnvelopeOfType(owner, "room.create.result");
		const ownerSeat = created.payload.seatId;

		player.send(JSON.stringify(serverEnvelope("room.join", { roomId: "friends", nickname: "player", password: "top-secret" }, "join")));
		const joined = await nextEnvelopeOfType(player, "room.join.result");
		const playerSeat = joined.payload.seatId;
		assert.equal(joined.payload.snapshot.requiresPassword, true);

		player.send(JSON.stringify(serverEnvelope("room.ready", { ready: true }, "ready")));
		assert.equal((await nextEnvelopeOfType(player, "room.ready.result")).payload.snapshot.state, "waiting");
		owner.send(JSON.stringify(serverEnvelope("room.start.prepare", { operationId: "game-1" }, "prepare")));
		assert.equal((await nextEnvelopeOfType(owner, "room.start.prepare.result")).payload.snapshot.state, "start-pending");
		owner.send(
			JSON.stringify(
				serverEnvelope(
					"room.start.commit",
					{ operationId: "game-1", seatBindings: { [ownerSeat]: "game-owner", [playerSeat]: "game-player" } },
					"commit"
				)
			)
		);
		assert.equal((await nextEnvelopeOfType(owner, "room.start.commit.result")).payload.snapshot.state, "playing");
		assert.equal(JSON.stringify(logs).includes("top-secret"), false);
		owner.close();
		player.close();
	});

	test("notifies the authoritative host immediately when a modern seated client disconnects", async () => {
		const { wsUrl } = await startServer();
		const owner = await modernSocket(wsUrl);
		const player = await modernSocket(wsUrl);
		owner.send(JSON.stringify(serverEnvelope("room.create", { roomId: "takeover", nickname: "owner" }, "create")));
		await nextEnvelopeOfType(owner, "room.create.result");
		player.send(JSON.stringify(serverEnvelope("room.join", { roomId: "takeover", nickname: "player" }, "join")));
		const joined = await nextEnvelopeOfType(player, "room.join.result");
		assert.ok(joined.payload.recoveryToken);
		const connected = await nextArrayOfType(owner, "onconnection");
		const relayConnectionId = connected[1];
		const startedAt = Date.now();
		player.close();
		const closed = await nextArrayOfType(owner, "onclose");
		assert.equal(closed[1], relayConnectionId);
		assert.ok(Date.now() - startedAt < 1_000);
		owner.close();
	});

	test("lists waiting modern rooms without revealing password material", async () => {
		const { wsUrl, logs } = await startServer();
		const owner = await modernSocket(wsUrl);
		const visitor = await modernSocket(wsUrl);
		owner.send(JSON.stringify(serverEnvelope("room.create", { roomId: "listed", nickname: "owner", password: "hunter2" }, "create")));
		await nextEnvelopeOfType(owner, "room.create.result");
		visitor.send(JSON.stringify(serverEnvelope("room.list", {}, "list")));
		const listed = await nextEnvelopeOfType(visitor, "room.list.result");
		assert.equal(listed.payload.rooms.length, 1);
		assert.deepEqual(
			{ roomId: listed.payload.rooms[0].roomId, requiresPassword: listed.payload.rooms[0].requiresPassword, players: listed.payload.rooms[0].players },
			{ roomId: "listed", requiresPassword: true, players: 1 }
		);
		assert.equal(JSON.stringify(listed.payload).includes("hunter2"), false);
		assert.equal(JSON.stringify(logs).includes("hunter2"), false);

		owner.send(JSON.stringify(serverEnvelope("room.start.prepare", { operationId: "start-listed" }, "prepare")));
		await nextEnvelopeOfType(owner, "error");
		visitor.send(JSON.stringify(serverEnvelope("room.list", {}, "list-2")));
		const stillWaiting = await nextEnvelopeOfType(visitor, "room.list.result");
		assert.equal(stillWaiting.payload.rooms.length, 1);
		owner.close();
		visitor.close();
	});
});

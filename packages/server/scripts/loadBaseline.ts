import { PROTOCOL_CURRENT, serverEnvelope } from "@noname/protocol";
import WebSocket from "ws";
import { createServer } from "../src/server/createServer";

const CONNECTIONS = 100;
const ROOMS = 20;
const PLAYERS_PER_ROOM = CONNECTIONS / ROOMS;

interface Socket {
	ws: WebSocket;
	queue: any[];
	waiters: Array<(value: any) => void>;
	connectionId?: string;
}

function next(socket: Socket): Promise<any> {
	if (socket.queue.length) return Promise.resolve(socket.queue.shift());
	return new Promise(resolve => socket.waiters.push(resolve));
}

const TIMED_OUT = Symbol("timed-out");

async function waitFor(socket: Socket, predicate: (message: any) => boolean, label: string, timeoutMs = 15_000): Promise<any> {
	const deadline = Date.now() + timeoutMs;
	const ignored: string[] = [];
	while (Date.now() < deadline) {
		const remaining = Math.max(1, deadline - Date.now());
		const message = await Promise.race([
			next(socket),
			new Promise<typeof TIMED_OUT>(resolve => setTimeout(() => resolve(TIMED_OUT), remaining)),
		]);
		if (message === TIMED_OUT) break;
		if (predicate(message)) return message;
		ignored.push(Array.isArray(message) ? `array:${message[0]}` : `${message?.type ?? "unknown"}`);
	}
	throw new Error(`Timed out waiting for ${label}; ignored [${ignored.join(", ")}]`);
}

async function connect(url: string): Promise<Socket> {
	const ws = new WebSocket(url);
	const socket: Socket = { ws, queue: [], waiters: [] };
	ws.on("message", data => {
		const raw = data.toString();
		if (raw === "heartbeat") {
			ws.send("heartbeat");
			return;
		}
		const parsed = JSON.parse(raw);
		const waiter = socket.waiters.shift();
		if (waiter) waiter(parsed);
		else socket.queue.push(parsed);
	});
	await new Promise<void>((resolve, reject) => {
		ws.once("open", () => resolve());
		ws.once("error", reject);
	});
	ws.send(
		JSON.stringify(
			serverEnvelope("hello", {
				protocol: { current: PROTOCOL_CURRENT, min: PROTOCOL_CURRENT, max: PROTOCOL_CURRENT },
				platform: "web",
				content: { version: "1.11.6", buildHash: "load", extensionsEnabled: false },
			})
		)
	);
	const welcome = await waitFor(socket, message => message?.type === "welcome", "welcome");
	socket.connectionId = welcome.payload.connectionId;
	return socket;
}

async function main() {
	const logs: Array<Record<string, unknown>> = [];
	const server = createServer({
		port: 0,
		host: "127.0.0.1",
		maxConnectionsPerIp: CONNECTIONS + 20,
		maxRooms: ROOMS + 5,
		maxJoinAttemptsPerWindow: CONNECTIONS + 20,
		logger: entry => logs.push(entry as unknown as Record<string, unknown>),
	});
	await server.start();
	const address = server.address();
	if (!address) throw new Error("Server did not start");
	const url = `ws://127.0.0.1:${address.port}/ws`;
	const startedAt = Date.now();
	const sockets: Socket[] = [];

	try {
		for (let index = 0; index < CONNECTIONS; index++) sockets.push(await connect(url));
		console.log(`connected ${sockets.length} clients in ${Date.now() - startedAt}ms`);

		for (let room = 0; room < ROOMS; room++) {
			const members = sockets.slice(room * PLAYERS_PER_ROOM, (room + 1) * PLAYERS_PER_ROOM);
			const roomId = `load-room-${room}`;
			const owner = members[0];
			owner.ws.send(JSON.stringify(serverEnvelope("room.create", { roomId, nickname: `owner-${room}`, password: "load-secret" }, `create-${room}`)));
			await waitFor(owner, message => message?.type === "room.create.result", "room create");

			for (let index = 1; index < members.length; index++) {
				const member = members[index];
				member.ws.send(JSON.stringify(serverEnvelope("room.join", { roomId, nickname: `p-${room}-${index}`, password: "load-secret" }, `join-${room}-${index}`)));
				const joined = await waitFor(member, message => message?.type === "room.join.result", "room join");
				if (joined.payload.snapshot.seats.length !== index + 1) throw new Error(`Room ${roomId} seat count mismatch`);
				member.ws.send(JSON.stringify(serverEnvelope("room.ready", { ready: true }, `ready-${room}-${index}`)));
			}
		}
		console.log(`built ${ROOMS} rooms across ${CONNECTIONS} clients in ${Date.now() - startedAt}ms`);

		const listing = sockets[0];
		const probeStartedAt = Date.now();
		listing.ws.send(JSON.stringify(serverEnvelope("room.list", {}, "list")));
		const listed = await waitFor(listing, message => message?.type === "room.list.result", "room list");
		const probeLatency = Date.now() - probeStartedAt;
		if (listed.payload.rooms.length !== ROOMS) throw new Error(`Expected ${ROOMS} rooms, saw ${listed.payload.rooms.length}`);
		if (listed.payload.rooms.some((room: any) => room.players !== PLAYERS_PER_ROOM)) throw new Error("Room isolation was violated");
		if (JSON.stringify(listed.payload).includes("load-secret")) throw new Error("Lobby leaked a room password");
		console.log(`lobby probe latency ${probeLatency}ms, all ${ROOMS} rooms isolated`);

		let rejected = false;
		for (let room = 0; room < 8 && !rejected; room++) {
			const overflow = await connect(url);
			overflow.ws.send(JSON.stringify(serverEnvelope("room.create", { roomId: `overflow-${room}`, nickname: "overflow" }, `overflow-${room}`)));
			const result = await waitFor(overflow, message => message?.type === "room.create.result" || message?.type === "error", "overflow create");
			overflow.ws.close();
			if (result.type === "error") {
				if (result.payload.code !== "capacity_exceeded") throw new Error(`Unexpected overflow error: ${result.payload.code}`);
				rejected = true;
			}
		}
		if (!rejected) throw new Error("Room capacity was never enforced");
		console.log("room capacity rejected new rooms while existing rooms stayed intact");

		const stillAlive = sockets[PLAYERS_PER_ROOM];
		stillAlive.ws.send(JSON.stringify(serverEnvelope("ping", {}, "alive")));
		await waitFor(stillAlive, message => message?.type === "pong", "pong");
		console.log("existing room responded after capacity rejection");
		console.log(`total elapsed ${Date.now() - startedAt}ms`);
	} finally {
		for (const socket of sockets) socket.ws.close();
		await server.stop();
		const problems = logs.filter(entry => entry.level !== "info");
		if (problems.length) console.log(`server warnings/errors: ${JSON.stringify(problems.slice(0, 5))}`);
	}
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});

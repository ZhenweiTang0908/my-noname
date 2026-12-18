import type { IncomingMessage } from "node:http";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
	DEFAULT_LIMITS,
	SERVER_PROTOCOL,
	parseClientEnvelope,
	parseClientHello,
	protocolError,
	rangesOverlap,
	serverEnvelope,
	type ClientHelloPayload,
	type ServerErrorPayload,
} from "@noname/protocol";
import { WebSocket, WebSocketServer } from "ws";

import type { ServerInstance, ServerOptions } from "../types";
import { ModernRoomService, type RoomResult, type RoomSnapshot } from "./modernRooms";

interface Client extends WebSocket {
	wsid: string;
	nickname: string;
	avatar: string;
	clientIp: string;
	onlineKey?: string;
	status?: string;
	owner?: Client;
	room?: Room;
	servermode?: boolean;
	beat?: boolean;
	keyCheck?: NodeJS.Timeout;
	heartbeat?: NodeJS.Timeout;
	protocolMode?: "modern" | "legacy";
	hello?: ClientHelloPayload;
	rateWindowStartedAt?: number;
	rateWindowMessages?: number;
}

interface Room {
	key: string;
	owner?: Client;
	config?: any;
	servermode?: boolean;
}

interface EventItem {
	id: string;
	creator: string;
	nickname: string;
	avatar: string;
	utc: number;
	day: number;
	hour: number;
	content: string;
	members: string[];
}

export function createServer(options: ServerOptions = {}): ServerInstance {
	const port = options.port ?? 8082;
	const host = options.host ?? "0.0.0.0";
	const limits = {
		maxMessageBytes: options.maxMessageBytes ?? DEFAULT_LIMITS.maxMessageBytes,
		maxConnectionsPerIp: options.maxConnectionsPerIp ?? DEFAULT_LIMITS.maxConnectionsPerIp,
		maxRooms: options.maxRooms ?? DEFAULT_LIMITS.maxRooms,
		maxPlayersPerRoom: options.maxPlayersPerRoom ?? DEFAULT_LIMITS.maxPlayersPerRoom,
		maxObserversPerRoom: options.maxObserversPerRoom ?? DEFAULT_LIMITS.maxObserversPerRoom,
		maxJoinAttemptsPerWindow: options.maxJoinAttemptsPerWindow ?? DEFAULT_LIMITS.maxJoinAttemptsPerWindow,
		maxJoinFailuresPerWindow: options.maxJoinFailuresPerWindow ?? DEFAULT_LIMITS.maxJoinFailuresPerWindow,
		messageRateWindowMs: options.messageRateWindowMs ?? DEFAULT_LIMITS.messageRateWindowMs,
		maxMessagesPerWindow: options.maxMessagesPerWindow ?? DEFAULT_LIMITS.maxMessagesPerWindow,
	};
	const logger =
		options.logger ??
		(entry => {
			const output = JSON.stringify(entry);
			if (entry.level === "error") console.error(output);
			else if (entry.level === "warn") console.warn(output);
			else console.log(output);
		});

	const clients = new Map<string, Client>();
	const rooms = new Map<string, Room>();
	const modernRooms = new ModernRoomService({
		maxRooms: limits.maxRooms,
		maxPlayers: limits.maxPlayersPerRoom,
		maxObservers: limits.maxObserversPerRoom,
		maxJoinAttemptsPerWindow: limits.maxJoinAttemptsPerWindow,
		maxJoinFailuresPerWindow: limits.maxJoinFailuresPerWindow,
	});
	const events: EventItem[] = [];

	const bannedKeys = new Set<string>();
	const bannedIps = new Set<string>();
	const bannedKeyWords: string[] = [];

	let wss: WebSocketServer | undefined;
	let httpServer: HttpServer | undefined;
	let roomLeaseSweep: NodeJS.Timeout | undefined;
	let ready = false;

	const log = (level: "info" | "warn" | "error", event: string, fields: Omit<Parameters<typeof logger>[0], "time" | "level" | "event"> = {}) => {
		logger({ time: new Date().toISOString(), level, event, ...fields });
	};

	const clearClientTimers = (client: Client) => {
		clearTimeout(client.keyCheck);
		clearInterval(client.heartbeat);
	};

	const sendEnvelope = (client: Client, type: string, payload: unknown, requestId?: string) => {
		try {
			client.send(JSON.stringify(serverEnvelope(type, payload, requestId)));
		} catch {
			client.close();
		}
	};

	const sendProtocolError = (client: Client, error: ServerErrorPayload, requestId?: string) => {
		sendEnvelope(client, "error", error, requestId);
		log("warn", "protocol_rejected", { connectionId: client.wsid, code: error.code, message: error.message });
	};

	const checkRateLimit = (client: Client): boolean => {
		const now = Date.now();
		if (!client.rateWindowStartedAt || now - client.rateWindowStartedAt >= limits.messageRateWindowMs) {
			client.rateWindowStartedAt = now;
			client.rateWindowMessages = 0;
		}
		client.rateWindowMessages = (client.rateWindowMessages ?? 0) + 1;
		return client.rateWindowMessages <= limits.maxMessagesPerWindow;
	};

	const util = {
		nickname(str: any): string {
			return typeof str === "string" ? str.slice(0, 12) : "无名玩家";
		},

		isBanned(str: string): boolean {
			return bannedKeyWords.some(k => str.includes(k));
		},

		sendl(client: Client, ...args: any[]) {
			try {
				client.send(JSON.stringify(args));
			} catch {
				client.close();
			}
		},

		newId(): string {
			return Math.floor(1e9 + Math.random() * 9e9).toString();
		},

		buildRoomList(): any[] {
			const roomList: any[] = [];
			const clientCount = new Map<string, number>();

			// init counter
			rooms.forEach((room, key) => clientCount.set(key, 0));

			// count clients per room
			clients.forEach(c => {
				if (c.room && !c.servermode) {
					const key = c.room.key;
					clientCount.set(key, (clientCount.get(key) || 0) + 1);
				}
			});

			// build output list
			rooms.forEach((room, key) => {
				const count = clientCount.get(key) || 0;
				if (room.servermode) {
					roomList.push("server");
				} else if (room.owner && room.config) {
					if (count === 0) {
						util.sendl(room.owner, "reloadroom");
					}
					roomList.push([room.owner.nickname, room.owner.avatar, room.config, count, room.key]);
				}
			});

			return roomList;
		},

		buildClientList(): any[] {
			const out: any[] = [];
			clients.forEach(c => {
				out.push([c.nickname, c.avatar, !c.room, c.status, c.wsid, c.onlineKey]);
			});
			return out;
		},

		updateRooms() {
			const roomList = util.buildRoomList();
			const clientList = util.buildClientList();
			clients.forEach(c => {
				if (!c.room) util.sendl(c, "updaterooms", roomList, clientList);
			});
		},

		updateClients() {
			const list = util.buildClientList();
			clients.forEach(c => {
				if (!c.room) util.sendl(c, "updateclients", list);
			});
		},

		checkEvents() {
			const now = Date.now();
			for (let i = 0; i < events.length; i++) {
				if (events[i].utc <= now) {
					events.splice(i--, 1);
				}
			}
			return events;
		},

		updateEvents() {
			util.checkEvents();
			clients.forEach(c => {
				if (!c.room) util.sendl(c, "updateevents", events);
			});
		},
	};

	const handlers: Record<string, (client: Client, ...args: any[]) => void> = {
		create(client: Client, key: string, nickname: string, avatar: string, config: any, mode: string) {
			if (client.onlineKey !== key) return;
			if (!rooms.has(key) && rooms.size >= limits.maxRooms) {
				return util.sendl(client, "denied", "capacity");
			}

			client.nickname = util.nickname(nickname);
			client.avatar = avatar;

			const room: Room = { key, owner: client };
			rooms.set(key, room);

			client.room = room;
			delete client.status;

			util.sendl(client, "createroom", key);
			util.updateRooms();
		},

		enter(client: Client, key: string, nickname: string, avatar: string) {
			const room = rooms.get(key);
			if (!room) return util.sendl(client, "enterroomfailed");

			client.nickname = util.nickname(nickname);
			client.avatar = avatar;
			client.room = room;
			delete client.status;

			if (!room.owner) return util.sendl(client, "enterroomfailed");

			if (!room.config || (room.config.gameStarted && (!room.config.observe || !room.config.observeReady))) {
				return util.sendl(client, "enterroomfailed");
			}

			client.owner = room.owner;
			util.sendl(room.owner, "onconnection", client.wsid);
			util.updateRooms();
		},

		changeAvatar(client: Client, nickname: string, avatar: string) {
			client.nickname = util.nickname(nickname);
			client.avatar = avatar;
			util.updateClients();
		},

		key(client: Client, id: any) {
			if (!id || typeof id !== "object") {
				util.sendl(client, "denied", "key");
				return client.close();
			}
			if (bannedKeys.has(id[0])) {
				bannedIps.add(client.clientIp);
				return client.close();
			}
			client.onlineKey = id[0];
			clearTimeout(client.keyCheck);
		},

		events(client: Client, cfg: any, id: string, type: string) {
			if (bannedKeys.has(id) || typeof id !== "string" || client.onlineKey !== id) {
				bannedIps.add(client.clientIp);
				client.close();
				return;
			}

			let changed = false;
			const now = Date.now();

			if (typeof cfg === "string") {
				// join / leave existing event
				for (let ev of events) {
					if (ev.id === cfg) {
						if (type === "join" && !ev.members.includes(id)) {
							ev.members.push(id);
							changed = true;
						}
						if (type === "leave") {
							const idx = ev.members.indexOf(id);
							if (idx !== -1) {
								ev.members.splice(idx, 1);
								if (ev.members.length === 0) {
									const index = events.indexOf(ev);
									events.splice(index, 1);
								}
								changed = true;
							}
						}
					}
				}
			} else if (cfg && typeof cfg === "object" && "utc" in cfg && "day" in cfg && "hour" in cfg && "content" in cfg) {
				if (events.length >= 20) util.sendl(client, "eventsdenied", "total");
				else if (cfg.utc <= now) util.sendl(client, "eventsdenied", "time");
				else if (util.isBanned(cfg.content)) util.sendl(client, "eventsdenied", "ban");
				else {
					const item: EventItem = {
						...cfg,
						nickname: util.nickname(cfg.nickname),
						avatar: cfg.avatar || "caocao",
						creator: id,
						id: util.newId(),
						members: [id],
					};
					events.unshift(item);
					changed = true;
				}
			}

			if (changed) util.updateEvents();
		},

		config(client: Client, config: any) {
			const room = client.room;
			if (!room || room.owner !== client) return;

			if (room.servermode) {
				room.servermode = false;
			}
			room.config = config;
			util.updateRooms();
		},

		status(client: Client, str: any) {
			if (typeof str === "string") client.status = str;
			else delete client.status;
			util.updateClients();
		},

		send(client: Client, id: string, message: string) {
			const target = clients.get(id);
			if (target && target.owner === client) {
				try {
					target.send(message);
				} catch {
					target.close();
				}
			}
		},

		close(client: Client, id: string) {
			const target = clients.get(id);
			if (target && target.owner === client) target.close();
		},
	};

	const broadcastModernRoom = (snapshot: RoomSnapshot) => {
		for (const connectionId of modernRooms.connectionIds(snapshot.roomId)) {
			const target = clients.get(connectionId);
			if (target) sendEnvelope(target, "room.snapshot", snapshot);
		}
	};

	const sendRoomResult = (client: Client, responseType: string, result: RoomResult, requestId?: string) => {
		if (result.error) sendProtocolError(client, result.error, requestId);
		else {
			sendEnvelope(
				client,
				responseType,
					{ seatId: result.seatId, recoveryToken: result.recoveryToken, gamePlayerId: result.gamePlayerId, snapshot: result.snapshot },
				requestId
			);
			for (const credential of result.rotatedCredentials ?? []) {
				const target = clients.get(credential.connectionId);
				if (target) sendEnvelope(target, "room.recovery", { recoveryToken: credential.recoveryToken, reason: "game-start" });
			}
			if (result.snapshot) broadcastModernRoom(result.snapshot);
		}
		if (result.replacedConnectionId) {
			const replaced = clients.get(result.replacedConnectionId);
			if (replaced) {
				sendEnvelope(replaced, "room.replaced", { reason: "newer-recovery" });
				replaced.close(1008, "connection replaced");
			}
		}
		if (result.kickedConnectionId) {
			const removed = clients.get(result.kickedConnectionId);
			if (removed) {
				sendEnvelope(removed, "room.removed", { reason: "removed-by-owner" });
				removed.close(1008, "removed by room owner");
			}
		}
		if (result.closeConnection) setTimeout(() => client.close(1008, "authentication failed"), 100);
	};

	const attachModernRelay = (client: Client, result: RoomResult) => {
		if (!result.snapshot || !result.seatId || result.seatId === result.snapshot.ownerSeatId) return;
		const ownerConnectionId = modernRooms.ownerConnectionId(result.snapshot.roomId);
		const owner = ownerConnectionId ? clients.get(ownerConnectionId) : undefined;
		if (!owner) return;
		client.owner = owner;
		util.sendl(owner, "onconnection", client.wsid);
		sendEnvelope(owner, "room.seat", { connectionId: client.wsid, seatId: result.seatId });
	};

	const handleModernMessage = async (client: Client, parsed: unknown): Promise<void> => {
		const result = parseClientEnvelope(parsed);
		if (result.error) {
			sendProtocolError(client, result.error);
			return;
		}
		const envelope = result.envelope!;
		if (envelope.type === "hello") {
			const hello = parseClientHello(envelope.payload);
			if (hello.error) {
				sendProtocolError(client, hello.error, envelope.requestId);
				return;
			}
			if (!rangesOverlap(hello.value!.protocol, SERVER_PROTOCOL)) {
				sendProtocolError(
					client,
					protocolError("protocol_mismatch", "Client and server protocol ranges do not overlap", false, {
						client: hello.value!.protocol,
						server: SERVER_PROTOCOL,
					}),
					envelope.requestId
				);
				return;
			}
			client.protocolMode = "modern";
			client.hello = hello.value;
			clearTimeout(client.keyCheck);
			sendEnvelope(client, "welcome", { connectionId: client.wsid, protocol: SERVER_PROTOCOL, legacy: false }, envelope.requestId);
			log("info", "protocol_ready", { connectionId: client.wsid });
			return;
		}
		if (client.protocolMode !== "modern") {
			sendProtocolError(client, protocolError("handshake_required", "Send a compatible hello message first"), envelope.requestId);
			return;
		}
		if (envelope.type === "ping") {
			sendEnvelope(client, "pong", { time: Date.now() }, envelope.requestId);
			return;
		}
		const modernClient = { connectionId: client.wsid, ip: client.clientIp };
		if (envelope.type === "room.list") {
			sendEnvelope(client, "room.list.result", { rooms: modernRooms.list() }, envelope.requestId);
			return;
		}
		if (envelope.type === "room.create") {
			sendRoomResult(client, "room.create.result", await modernRooms.create(modernClient, envelope.payload), envelope.requestId);
			return;
		}
		if (envelope.type === "room.join") {
			const roomResult = await modernRooms.join(modernClient, envelope.payload);
			attachModernRelay(client, roomResult);
			sendRoomResult(client, "room.join.result", roomResult, envelope.requestId);
			return;
		}
		if (envelope.type === "room.recover") {
			const roomResult = modernRooms.recover(modernClient, envelope.payload);
			// The recovered client must learn its seat before the host relays game state to it.
			sendRoomResult(client, "room.recover.result", roomResult, envelope.requestId);
			attachModernRelay(client, roomResult);
			return;
		}
		if (envelope.type === "room.recover.confirm") {
			const seatId = typeof envelope.payload === "object" && envelope.payload !== null ? (envelope.payload as { seatId?: unknown }).seatId : undefined;
			sendRoomResult(client, "room.recover.confirm.result", modernRooms.confirmResume(modernClient, seatId), envelope.requestId);
			return;
		}
		if (envelope.type === "room.kick") {
			const seatId = typeof envelope.payload === "object" && envelope.payload !== null ? (envelope.payload as { seatId?: unknown }).seatId : undefined;
			sendRoomResult(client, "room.kick.result", modernRooms.kick(modernClient, seatId), envelope.requestId);
			return;
		}
		if (envelope.type === "room.ready") {
			const ready = typeof envelope.payload === "object" && envelope.payload !== null ? (envelope.payload as { ready?: unknown }).ready : undefined;
			sendRoomResult(client, "room.ready.result", modernRooms.setReady(modernClient, ready), envelope.requestId);
			return;
		}
		if (envelope.type === "room.config") {
			sendRoomResult(client, "room.config.result", modernRooms.updateConfig(modernClient, envelope.payload), envelope.requestId);
			return;
		}
		if (envelope.type === "room.start.prepare") {
			const operationId =
				typeof envelope.payload === "object" && envelope.payload !== null ? (envelope.payload as { operationId?: unknown }).operationId : undefined;
			sendRoomResult(client, "room.start.prepare.result", modernRooms.prepareStart(modernClient, operationId), envelope.requestId);
			return;
		}
		if (envelope.type === "room.start.commit") {
			sendRoomResult(client, "room.start.commit.result", modernRooms.commitStart(modernClient, envelope.payload), envelope.requestId);
			return;
		}
		if (envelope.type === "room.start.abort") {
			const operationId =
				typeof envelope.payload === "object" && envelope.payload !== null ? (envelope.payload as { operationId?: unknown }).operationId : undefined;
			sendRoomResult(client, "room.start.abort.result", modernRooms.abortStart(modernClient, operationId), envelope.requestId);
			return;
		}
		if (envelope.type === "room.finish") {
			const operationId =
				typeof envelope.payload === "object" && envelope.payload !== null ? (envelope.payload as { operationId?: unknown }).operationId : undefined;
			sendRoomResult(client, "room.finish.result", modernRooms.finish(modernClient, operationId), envelope.requestId);
			return;
		}
		sendProtocolError(client, protocolError("invalid_message", `Unknown message type: ${envelope.type}`), envelope.requestId);
	};

	const handleConnection = (ws: WebSocket, req: IncomingMessage) => {
		const client = ws as Client;
		const ip = req.socket.remoteAddress ?? "";

		// ban check
		if (bannedIps.has(ip)) {
			util.sendl(client, "denied", "banned");
			return setTimeout(() => ws.close(), 500);
		}
		const ipConnections = [...clients.values()].filter(existing => existing.clientIp === ip).length;
		if (ipConnections >= limits.maxConnectionsPerIp) {
			sendEnvelope(client, "error", protocolError("capacity_exceeded", "Too many connections from this address", true));
			log("warn", "connection_rejected", { code: "ip_capacity" });
			return setTimeout(() => ws.close(1008, "connection limit"), 100);
		}

		client.wsid = util.newId();
		client.clientIp = ip;
		clients.set(client.wsid, client);
		log("info", "connection_opened", { connectionId: client.wsid });

		client.keyCheck = setTimeout(() => {
			util.sendl(client, "denied", "key");
			setTimeout(() => client.close(), 500);
		}, 2000);

		util.sendl(client, "roomlist", util.buildRoomList(), util.checkEvents(), util.buildClientList(), client.wsid);

		// heartbeat
		client.heartbeat = setInterval(() => {
			if (client.beat) {
				client.close();
				clearInterval(client.heartbeat);
				return;
			}
			client.beat = true;
			try {
				client.send("heartbeat");
			} catch {
				client.close();
			}
		}, 10_000);

		client.on("error", error => {
			const code = "code" in error && typeof error.code === "string" ? error.code : "websocket_error";
			log("warn", "websocket_error", {
				connectionId: client.wsid,
				code,
				message: "WebSocket connection error",
			});
		});

		// message handler
		client.on("message", msg => {
			if (!checkRateLimit(client)) {
				sendProtocolError(client, protocolError("rate_limited", "Message rate limit exceeded", true));
				client.close(1008, "rate limit");
				return;
			}
			const raw = msg.toString();
			if (raw === "heartbeat") {
				client.beat = false;
				return;
			}

			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
			} catch {
				sendProtocolError(client, protocolError("invalid_message", "Message must be valid JSON"));
				return;
			}
			if (!Array.isArray(parsed)) {
				void handleModernMessage(client, parsed).catch(() => {
					sendProtocolError(client, protocolError("internal_error", "Unable to process message", true));
					log("error", "modern_message_failed", { connectionId: client.wsid, code: "internal_error" });
				});
				return;
			}

			// Legacy game messages still travel through the authoritative host.
			if (client.owner) {
				util.sendl(client.owner, "onmessage", client.wsid, raw);
				return;
			}
			client.protocolMode ??= "legacy";
			const arr = parsed;

			if (arr.shift() !== "server") return;

			const type = arr.shift();
			const handler = handlers[type];
			if (!handler) return;

			handler(client, ...arr);
		});

		// disconnect handler
		client.on("close", () => {
			clearClientTimers(client);
			const modernSnapshot = modernRooms.disconnect(client.wsid);
			if (modernSnapshot) {
				broadcastModernRoom(modernSnapshot);
				// 房主离开后房间即结束：先让房内客户端收到 closed 快照，再释放房间号。
				if (modernSnapshot.state === "closed") modernRooms.discard(modernSnapshot.roomId);
			}

			// remove rooms owned by this client
			rooms.forEach((room, key) => {
				if (room.owner === client) {
					// notify all clients in this room
					clients.forEach(c => {
						if (c.room === room && c !== client) {
							util.sendl(c, "selfclose");
						}
					});
					rooms.delete(key);
				}
			});

			// notify owner if client was slave
			if (client.owner) util.sendl(client.owner, "onclose", client.wsid);

			clients.delete(client.wsid);
			log("info", "connection_closed", { connectionId: client.wsid });

			if (client.room) util.updateRooms();
			else util.updateClients();
		});
	};

	return {
		start() {
			if (wss || httpServer) return Promise.resolve();

			return new Promise<void>((resolve, reject) => {
				const server = createHttpServer((req, res) => {
					if (req.method === "GET" && req.url === "/health/live") {
						res.writeHead(200, { "content-type": "application/json" });
						res.end(JSON.stringify({ status: "ok" }));
						return;
					}
					if (req.method === "GET" && req.url === "/health/ready") {
						res.writeHead(ready ? 200 : 503, { "content-type": "application/json" });
						res.end(JSON.stringify({ status: ready ? "ready" : "starting", websocket: ready }));
						return;
					}
					res.writeHead(404).end();
				});
				const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: limits.maxMessageBytes });

				const handleError = (error: Error) => {
					server.off("listening", handleListening);
					ready = false;
					webSocketServer.close();
					httpServer = undefined;
					wss = undefined;
					reject(error);
				};
				const handleListening = () => {
					server.off("error", handleError);
					ready = true;
					log("info", "server_ready");
					resolve();
				};

				server.once("error", handleError);
				server.once("listening", handleListening);
				server.on("upgrade", (req, socket, head) => {
					const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
					if (pathname !== "/" && pathname !== "/ws") {
						socket.destroy();
						return;
					}
					webSocketServer.handleUpgrade(req, socket, head, upgraded => webSocketServer.emit("connection", upgraded, req));
				});
				webSocketServer.on("connection", handleConnection);
				roomLeaseSweep = setInterval(() => {
					for (const snapshot of modernRooms.expireDisconnected()) broadcastModernRoom(snapshot);
				}, 5_000);
				roomLeaseSweep.unref();
				httpServer = server;
				wss = webSocketServer;
				server.listen(port, host);
			});
		},

		stop() {
			if (!wss && !httpServer) return Promise.resolve();

			const webSocketServer = wss;
			const server = httpServer;
			ready = false;
			clearInterval(roomLeaseSweep);
			roomLeaseSweep = undefined;
			wss = undefined;
			httpServer = undefined;

			const curClients = [...clients];
			for (const [_, client] of curClients) {
				clearClientTimers(client);
				client.close();
			}

			return new Promise<void>((resolve, reject) => {
				webSocketServer?.close();
				if (!server) return resolve();
				server.close(error => {
					if (error) reject(error);
					else resolve();
				});
			});
		},

		address() {
			const current = httpServer?.address();
			if (!current || typeof current === "string") return undefined;
			return { host: (current as AddressInfo).address, port: (current as AddressInfo).port };
		},
	};
}

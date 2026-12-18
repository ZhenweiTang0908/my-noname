import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { DEFAULT_LIMITS, protocolError, type ServerErrorPayload } from "@noname/protocol";

const scrypt = promisify(scryptCallback);
const ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const START_TIMEOUT_MS = 15_000;
const RESUME_SYNC_TIMEOUT_MS = 15_000;
/** Configuration that does not express a game rule, so changing it keeps players ready. */
const READINESS_NEUTRAL_CONFIG_KEYS = new Set(["observe", "observeReady", "gameStarted", "choose_timeout"]);

export type RoomState = "waiting" | "start-pending" | "playing" | "finished" | "closed";
export type SeatRole = "player" | "observer";

interface PasswordDigest {
	salt: Buffer;
	digest: Buffer;
}

export interface ModernRoomClient {
	connectionId: string;
	ip: string;
}

export interface ModernSeat {
	seatId: string;
	connectionId: string | null;
	nickname: string;
	role: SeatRole;
	ready: boolean;
	connected: boolean;
	disconnectedAt?: number;
	/** Set while the host client is still restoring game state for a reconnecting seat. */
	resumePending?: boolean;
	resumePendingSince?: number;
}

interface StoredSeat extends ModernSeat {
	recoveryDigest: Buffer;
}

interface PendingStart {
	operationId: string;
	expiresAt: number;
}

interface ModernRoom {
	roomId: string;
	state: RoomState;
	ownerSeatId: string;
	password?: PasswordDigest;
	config: Record<string, unknown>;
	configRevision: number;
	seats: Map<string, StoredSeat>;
	pendingStart?: PendingStart;
	/** Authoritative seat-to-game-player mapping supplied by the host at start commit. */
	seatBindings?: Record<string, string>;
	completedOperations: Map<string, RoomResult>;
}

export interface RoomSnapshot {
	roomId: string;
	state: RoomState;
	requiresPassword: boolean;
	ownerSeatId: string;
	config: Record<string, unknown>;
	configRevision: number;
	seats: Array<Omit<ModernSeat, "connectionId">>;
	pendingStart?: { operationId: string; expiresAt: number };
}

export interface RoomResult {
	snapshot?: RoomSnapshot;
	seatId?: string;
	error?: ServerErrorPayload;
	closeConnection?: boolean;
	recoveryToken?: string;
	replacedConnectionId?: string;
	rotatedCredentials?: Array<{ connectionId: string; recoveryToken: string }>;
	pendingSync?: boolean;
	kickedConnectionId?: string;
	gamePlayerId?: string;
}

export interface ModernRoomOptions {
	maxRooms?: number;
	maxPlayers?: number;
	maxObservers?: number;
	maxJoinAttemptsPerWindow?: number;
	maxJoinFailuresPerWindow?: number;
}

interface PasswordJob {
	run: () => Promise<boolean>;
	resolve: (value: boolean) => void;
	reject: (error: unknown) => void;
	timer: NodeJS.Timeout;
}

class PasswordWorkQueue {
	#active = 0;
	#queue: PasswordJob[] = [];

	constructor(
		private readonly concurrency = 2,
		private readonly maxQueued = 32,
		private readonly timeoutMs = 5_000
	) {}

	run(task: () => Promise<boolean>): Promise<boolean> {
		if (this.#queue.length >= this.maxQueued) return Promise.reject(new Error("password_queue_full"));
		return new Promise<boolean>((resolve, reject) => {
			const job: PasswordJob = {
				run: task,
				resolve,
				reject,
				timer: setTimeout(() => {
					const index = this.#queue.indexOf(job);
					if (index >= 0) this.#queue.splice(index, 1);
					reject(new Error("password_timeout"));
				}, this.timeoutMs),
			};
			this.#queue.push(job);
			this.#drain();
		});
	}

	#drain() {
		while (this.#active < this.concurrency && this.#queue.length) {
			const job = this.#queue.shift()!;
			clearTimeout(job.timer);
			this.#active++;
			job
				.run()
				.then(job.resolve, job.reject)
				.finally(() => {
					this.#active--;
					this.#drain();
				});
		}
	}
}

function normalizePassword(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new TypeError("invalid_password");
	const normalized = value.trim();
	if (!normalized) return undefined;
	if ([...normalized].length > 64) throw new TypeError("invalid_password");
	return normalized;
}

async function hashPassword(password: string): Promise<PasswordDigest> {
	const salt = randomBytes(16);
	const digest = (await scrypt(password, salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })) as Buffer;
	return { salt, digest };
}

async function verifyPassword(password: string, stored: PasswordDigest): Promise<boolean> {
	const candidate = (await scrypt(password, stored.salt, stored.digest.length, {
		N: 16_384,
		r: 8,
		p: 1,
		maxmem: 64 * 1024 * 1024,
	})) as Buffer;
	return candidate.length === stored.digest.length && timingSafeEqual(candidate, stored.digest);
}

const invalid = (code: ServerErrorPayload["code"], message: string, retryable = false): RoomResult => ({
	error: protocolError(code, message, retryable),
});

export class ModernRoomService {
	#rooms = new Map<string, ModernRoom>();
	#seatByConnection = new Map<string, { roomId: string; seatId: string }>();
	#passwordFailures = new Map<string, number>();
	#joinAttemptsByIp = new Map<string, number[]>();
	#joinFailuresByIp = new Map<string, number[]>();
	#passwordQueue = new PasswordWorkQueue();
	private readonly maxRooms: number;
	private readonly maxPlayers: number;
	private readonly maxObservers: number;
	private readonly maxJoinAttempts: number;
	private readonly maxJoinFailures: number;

	constructor(options: ModernRoomOptions = {}) {
		this.maxRooms = options.maxRooms ?? DEFAULT_LIMITS.maxRooms;
		this.maxPlayers = options.maxPlayers ?? DEFAULT_LIMITS.maxPlayersPerRoom;
		this.maxObservers = options.maxObservers ?? DEFAULT_LIMITS.maxObserversPerRoom;
		this.maxJoinAttempts = options.maxJoinAttemptsPerWindow ?? DEFAULT_LIMITS.maxJoinAttemptsPerWindow;
		this.maxJoinFailures = options.maxJoinFailuresPerWindow ?? DEFAULT_LIMITS.maxJoinFailuresPerWindow;
	}

	get size() {
		return this.#rooms.size;
	}

	list() {
		return [...this.#rooms.values()]
			.filter(room => room.state === "waiting")
			.map(room => ({
				roomId: room.roomId,
				ownerNickname: room.seats.get(room.ownerSeatId)?.nickname ?? "房主",
				requiresPassword: Boolean(room.password),
				players: [...room.seats.values()].filter(seat => seat.role === "player").length,
				observers: [...room.seats.values()].filter(seat => seat.role === "observer").length,
				configRevision: room.configRevision,
				config: structuredClone(room.config),
			}));
	}

	async create(client: ModernRoomClient, payload: unknown): Promise<RoomResult> {
		if (!isRecord(payload)) return invalid("invalid_message", "Room create payload is invalid");
		const roomId = payload.roomId;
		const nickname = normalizeNickname(payload.nickname);
		if (typeof roomId !== "string" || !ROOM_ID.test(roomId) || !nickname) return invalid("invalid_message", "Room identity is invalid");
		if (this.#rooms.has(roomId)) return invalid("room_conflict", "Room already exists");
		if (this.#rooms.size >= this.maxRooms) return invalid("capacity_exceeded", "Room capacity reached", true);
		if (this.#seatByConnection.has(client.connectionId)) return invalid("room_conflict", "Connection already has a room seat");

		let password: string | undefined;
		try {
			password = normalizePassword(payload.password);
		} catch {
			return invalid("invalid_message", "Password must contain at most 64 characters");
		}
		const seatId = randomUUID();
		const credential = issueRecoveryCredential();
		const owner: StoredSeat = {
			seatId,
			connectionId: client.connectionId,
			nickname,
			role: "player",
			ready: true,
			connected: true,
			recoveryDigest: credential.digest,
		};
		const room: ModernRoom = {
			roomId,
			state: "waiting",
			ownerSeatId: seatId,
			...(password ? { password: await hashPassword(password) } : {}),
			config: isRecord(payload.config) ? structuredClone(payload.config) : {},
			configRevision: 1,
			seats: new Map([[seatId, owner]]),
			completedOperations: new Map(),
		};
		this.#rooms.set(roomId, room);
		this.#seatByConnection.set(client.connectionId, { roomId, seatId });
		return { seatId, recoveryToken: credential.token, snapshot: snapshot(room) };
	}

	async join(client: ModernRoomClient, payload: unknown): Promise<RoomResult> {
		if (!isRecord(payload) || typeof payload.roomId !== "string" || !ROOM_ID.test(payload.roomId)) {
			return invalid("authentication_failed", "Unable to join room");
		}
		const existing = this.#seatByConnection.get(client.connectionId);
		if (existing) {
			const room = this.#rooms.get(existing.roomId);
			if (room && room.roomId === payload.roomId) return { seatId: existing.seatId, snapshot: snapshot(room) };
			return invalid("room_conflict", "Connection already has a room seat");
		}
		const room = this.#rooms.get(payload.roomId);
		if (!room || room.state !== "waiting") return invalid("authentication_failed", "Unable to join room");
		if (!this.#allowJoinAttempt(client.ip)) return invalid("rate_limited", "Too many join attempts", true);
		if (room.password) {
			let supplied: string | undefined;
			try {
				supplied = normalizePassword(payload.password);
			} catch {
				supplied = undefined;
			}
			let matches = false;
			try {
				matches = Boolean(supplied && (await this.#passwordQueue.run(() => verifyPassword(supplied!, room.password!))));
			} catch {
				return invalid("capacity_exceeded", "Password verification is busy", true);
			}
			if (!matches) {
				this.#recordJoinFailure(client.ip);
				const failures = (this.#passwordFailures.get(client.connectionId) ?? 0) + 1;
				this.#passwordFailures.set(client.connectionId, failures);
				return { ...invalid("authentication_failed", "Unable to join room"), closeConnection: failures >= 5 };
			}
		}

		const nickname = normalizeNickname(payload.nickname);
		const role: SeatRole = payload.role === "observer" ? "observer" : "player";
		if (!nickname) return invalid("invalid_message", "Nickname is invalid");
		const count = [...room.seats.values()].filter(seat => seat.role === role).length;
		if ((role === "player" && count >= this.maxPlayers) || (role === "observer" && count >= this.maxObservers)) {
			return invalid("capacity_exceeded", "Room role capacity reached", true);
		}
		const seatId = randomUUID();
		const credential = issueRecoveryCredential();
		room.seats.set(seatId, {
			seatId,
			connectionId: client.connectionId,
			nickname,
			role,
			ready: false,
			connected: true,
			recoveryDigest: credential.digest,
		});
		this.#seatByConnection.set(client.connectionId, { roomId: room.roomId, seatId });
		this.#passwordFailures.delete(client.connectionId);
		return { seatId, recoveryToken: credential.token, snapshot: snapshot(room) };
	}

	recover(client: ModernRoomClient, payload: unknown): RoomResult {
		if (!isRecord(payload) || typeof payload.roomId !== "string" || typeof payload.recoveryToken !== "string") {
			return invalid("authentication_failed", "Unable to recover room seat");
		}
		const room = this.#rooms.get(payload.roomId);
		if (!room || room.state === "finished" || room.state === "closed") return invalid("authentication_failed", "Unable to recover room seat");
		const digest = digestRecoveryToken(payload.recoveryToken);
		const seat = [...room.seats.values()].find(candidate => safeEqual(candidate.recoveryDigest, digest));
		if (!seat) return invalid("authentication_failed", "Unable to recover room seat");
		const existing = this.#seatByConnection.get(client.connectionId);
		if (existing && (existing.roomId !== room.roomId || existing.seatId !== seat.seatId)) {
			return invalid("room_conflict", "Connection already has a room seat");
		}
		const replacedConnectionId = seat.connectionId && seat.connectionId !== client.connectionId ? seat.connectionId : undefined;
		if (replacedConnectionId) this.#seatByConnection.delete(replacedConnectionId);
		const credential = issueRecoveryCredential();
		seat.connectionId = client.connectionId;
		seat.connected = true;
		delete seat.disconnectedAt;
		seat.resumePending = true;
		seat.resumePendingSince = Date.now();
		seat.recoveryDigest = credential.digest;
		this.#seatByConnection.set(client.connectionId, { roomId: room.roomId, seatId: seat.seatId });
		return {
			seatId: seat.seatId,
			recoveryToken: credential.token,
			pendingSync: true,
			...(room.seatBindings?.[seat.seatId] ? { gamePlayerId: room.seatBindings[seat.seatId] } : {}),
			...(replacedConnectionId ? { replacedConnectionId } : {}),
			snapshot: snapshot(room),
		};
	}

	/** The host confirms it finished syncing game state, so the seat returns to human control. */
	confirmResume(client: ModernRoomClient, seatId: unknown): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can confirm a resume");
		if (typeof seatId !== "string") return invalid("invalid_message", "Seat id is invalid");
		const seat = resolved.room.seats.get(seatId);
		if (!seat) return invalid("room_not_found", "Recovered seat no longer exists");
		if (!seat.resumePending) return { snapshot: snapshot(resolved.room) };
		seat.resumePending = false;
		delete seat.resumePendingSince;
		const credential = issueRecoveryCredential();
		seat.recoveryDigest = credential.digest;
		return {
			snapshot: snapshot(resolved.room),
			rotatedCredentials: seat.connectionId ? [{ connectionId: seat.connectionId, recoveryToken: credential.token }] : [],
		};
	}

	/** Kick revokes the seat immediately: no grace period and no recovery credential. */
	kick(client: ModernRoomClient, seatId: unknown): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can remove a player");
		if (typeof seatId !== "string") return invalid("invalid_message", "Seat id is invalid");
		const { room } = resolved;
		const seat = room.seats.get(seatId);
		if (!seat) return invalid("room_not_found", "Seat not found");
		if (seat.seatId === room.ownerSeatId) return invalid("permission_denied", "The room owner cannot be removed");
		const kickedConnectionId = seat.connectionId ?? undefined;
		if (kickedConnectionId) this.#seatByConnection.delete(kickedConnectionId);
		room.seats.delete(seatId);
		return { snapshot: snapshot(room), ...(kickedConnectionId ? { kickedConnectionId } : {}) };
	}

	setReady(client: ModernRoomClient, ready: unknown): RoomResult {
		const resolved = this.#resolve(client);
		if (!resolved) return invalid("room_not_found", "Room seat not found");
		const { room, seat } = resolved;
		if (room.state !== "waiting") return invalid("invalid_state", "Room is not waiting");
		if (seat.role !== "player") return invalid("permission_denied", "Observers cannot become ready");
		seat.ready = seat.seatId === room.ownerSeatId ? true : ready === true;
		return { seatId: seat.seatId, snapshot: snapshot(room) };
	}

	updateConfig(client: ModernRoomClient, payload: unknown): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can update configuration");
		if (resolved.room.state !== "waiting") return invalid("invalid_state", "Room is not waiting");
		if (!isRecord(payload) || !isRecord(payload.config)) return invalid("invalid_message", "Configuration payload is invalid");
		const nextConfig = structuredClone(payload.config);
		const rulesChanged = rulesChangedBetween(resolved.room.config, nextConfig);
		resolved.room.config = nextConfig;
		resolved.room.configRevision++;
		if (rulesChanged) {
			for (const seat of resolved.room.seats.values()) if (seat.seatId !== resolved.room.ownerSeatId) seat.ready = false;
		}
		return { snapshot: snapshot(resolved.room) };
	}

	prepareStart(client: ModernRoomClient, operationId: unknown, now = Date.now()): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can start the game");
		const { room } = resolved;
		if (typeof operationId !== "string" || !operationId || operationId.length > 128) return invalid("invalid_message", "Operation id is invalid");
		const completed = room.completedOperations.get(operationId);
		if (completed) return completed;
		if (room.state === "start-pending" && room.pendingStart?.expiresAt <= now) {
			room.state = "waiting";
			delete room.pendingStart;
		}
		if (room.state !== "waiting") return invalid("invalid_state", "Room cannot start in its current state");
		const players = [...room.seats.values()].filter(seat => seat.role === "player");
		if (players.length < 2 || players.some(seat => !seat.connected || !seat.ready)) return invalid("invalid_state", "All seated players must be ready");
		room.state = "start-pending";
		room.pendingStart = { operationId, expiresAt: now + START_TIMEOUT_MS };
		return { snapshot: snapshot(room) };
	}

	commitStart(client: ModernRoomClient, payload: unknown, now = Date.now()): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can commit game start");
		const { room } = resolved;
		if (!isRecord(payload) || typeof payload.operationId !== "string" || !isRecord(payload.seatBindings)) {
			return invalid("invalid_message", "Start commit payload is invalid");
		}
		const completed = room.completedOperations.get(payload.operationId);
		if (completed) return completed;
		if (room.state !== "start-pending" || room.pendingStart?.operationId !== payload.operationId || room.pendingStart.expiresAt <= now) {
			if (room.state === "start-pending" && room.pendingStart?.expiresAt <= now) {
				room.state = "waiting";
				delete room.pendingStart;
			}
			return invalid("invalid_state", "Start operation is not pending");
		}
		const playerSeats = [...room.seats.values()].filter(seat => seat.role === "player").map(seat => seat.seatId);
		const bindingSeatIds = Object.keys(payload.seatBindings);
		const playerIds = Object.values(payload.seatBindings);
		if (
			bindingSeatIds.length !== playerSeats.length ||
			!playerSeats.every(id => bindingSeatIds.includes(id)) ||
			playerIds.some(id => typeof id !== "string" || !id || id.length > 128) ||
			new Set(playerIds).size !== playerIds.length
		) {
			return invalid("invalid_message", "Seat bindings must be one-to-one for every player");
		}
		room.state = "playing";
		delete room.pendingStart;
		room.seatBindings = { ...(payload.seatBindings as Record<string, string>) };
		const rotatedCredentials: Array<{ connectionId: string; recoveryToken: string }> = [];
		for (const seat of room.seats.values()) {
			const credential = issueRecoveryCredential();
			seat.recoveryDigest = credential.digest;
			if (seat.connectionId) rotatedCredentials.push({ connectionId: seat.connectionId, recoveryToken: credential.token });
		}
		const result = snapshot(room);
		const operationResult = { snapshot: result, rotatedCredentials };
		room.completedOperations.set(payload.operationId, operationResult);
		return operationResult;
	}

	abortStart(client: ModernRoomClient, operationId: unknown): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can abort game start");
		if (resolved.room.state === "start-pending" && resolved.room.pendingStart?.operationId === operationId) {
			resolved.room.state = "waiting";
			delete resolved.room.pendingStart;
		}
		return { snapshot: snapshot(resolved.room) };
	}

	finish(client: ModernRoomClient, operationId: unknown): RoomResult {
		const resolved = this.#resolveOwner(client);
		if (!resolved) return invalid("permission_denied", "Only the room owner can finish a game");
		const { room } = resolved;
		if (typeof operationId !== "string" || !operationId) return invalid("invalid_message", "Operation id is invalid");
		const completed = room.completedOperations.get(operationId);
		if (completed) return completed;
		if (room.state !== "playing" && room.state !== "finished") return invalid("invalid_state", "Room is not playing");
		room.state = "finished";
		const result = snapshot(room);
		const operationResult = { snapshot: result };
		room.completedOperations.set(operationId, operationResult);
		return operationResult;
	}

	disconnect(connectionId: string): RoomSnapshot | undefined {
		const binding = this.#seatByConnection.get(connectionId);
		if (!binding) return;
		const room = this.#rooms.get(binding.roomId);
		const seat = room?.seats.get(binding.seatId);
		this.#seatByConnection.delete(connectionId);
		this.#passwordFailures.delete(connectionId);
		if (!room || !seat) return;
		seat.connectionId = null;
		seat.connected = false;
		seat.disconnectedAt = Date.now();
		seat.ready = seat.seatId === room.ownerSeatId;
		if (seat.seatId === room.ownerSeatId) room.state = "closed";
		return snapshot(room);
	}

	connectionIds(roomId: string): string[] {
		const room = this.#rooms.get(roomId);
		return room ? [...room.seats.values()].flatMap(seat => (seat.connectionId ? [seat.connectionId] : [])) : [];
	}

	/**
	 * Drop a room the owner has left. The closed snapshot must be broadcast first so the remaining
	 * clients learn why the room ended; afterwards the room id must be released, otherwise the same
	 * player could never create a room again.
	 */
	discard(roomId: string): void {
		const room = this.#rooms.get(roomId);
		if (!room) return;
		for (const seat of room.seats.values()) {
			if (seat.connectionId) this.#seatByConnection.delete(seat.connectionId);
		}
		this.#rooms.delete(roomId);
	}

	ownerConnectionId(roomId: string): string | undefined {
		const room = this.#rooms.get(roomId);
		return room?.seats.get(room.ownerSeatId)?.connectionId ?? undefined;
	}

	expireDisconnected(now = Date.now(), graceMs = 60_000): RoomSnapshot[] {
		const changed: RoomSnapshot[] = [];
		for (const room of this.#rooms.values()) {
			if (room.state !== "waiting") continue;
			let removed = false;
			for (const [seatId, seat] of room.seats) {
				if (seatId === room.ownerSeatId) continue;
				if (seat.resumePending && seat.resumePendingSince && now - seat.resumePendingSince >= RESUME_SYNC_TIMEOUT_MS) {
					// Host sync did not complete: keep AI control and let the player retry.
					seat.resumePending = false;
					delete seat.resumePendingSince;
					if (seat.connectionId) this.#seatByConnection.delete(seat.connectionId);
					seat.connectionId = null;
					seat.connected = false;
					seat.ready = false;
					seat.disconnectedAt = now;
					removed = true;
					continue;
				}
				if (seat.connected || !seat.disconnectedAt || now - seat.disconnectedAt < graceMs) continue;
				room.seats.delete(seatId);
				removed = true;
			}
			if (removed) changed.push(snapshot(room));
		}
		return changed;
	}

	#resolve(client: ModernRoomClient) {
		const binding = this.#seatByConnection.get(client.connectionId);
		const room = binding ? this.#rooms.get(binding.roomId) : undefined;
		const seat = binding && room ? room.seats.get(binding.seatId) : undefined;
		return room && seat ? { room, seat } : undefined;
	}

	#resolveOwner(client: ModernRoomClient) {
		const resolved = this.#resolve(client);
		return resolved?.seat.seatId === resolved?.room.ownerSeatId ? resolved : undefined;
	}

	#allowJoinAttempt(ip: string, now = Date.now()) {
		const recentAttempts = (this.#joinAttemptsByIp.get(ip) ?? []).filter(value => now - value < 60_000);
		const recentFailures = (this.#joinFailuresByIp.get(ip) ?? []).filter(value => now - value < 60_000);
		this.#joinFailuresByIp.set(ip, recentFailures);
		if (recentFailures.length >= this.maxJoinFailures) return false;
		if (recentAttempts.length >= this.maxJoinAttempts) return false;
		recentAttempts.push(now);
		this.#joinAttemptsByIp.set(ip, recentAttempts);
		return true;
	}

	#recordJoinFailure(ip: string, now = Date.now()) {
		const recent = (this.#joinFailuresByIp.get(ip) ?? []).filter(value => now - value < 60_000);
		recent.push(now);
		this.#joinFailuresByIp.set(ip, recent);
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeNickname(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	const nickname = value.trim();
	return nickname ? [...nickname].slice(0, 12).join("") : undefined;
}

/** Detect a game-rule change on the server so a client cannot skip the readiness reset. */
function rulesChangedBetween(previous: Record<string, unknown>, next: Record<string, unknown>): boolean {
	for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
		if (READINESS_NEUTRAL_CONFIG_KEYS.has(key)) continue;
		if (stableValue(previous[key]) !== stableValue(next[key])) return true;
	}
	return false;
}

function stableValue(value: unknown): string {
	if (value === null || typeof value !== "object") return typeof value === "undefined" ? "undefined" : JSON.stringify(value)!;
	if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item)}`)
		.join(",")}}`;
}

function snapshot(room: ModernRoom): RoomSnapshot {
	return {
		roomId: room.roomId,
		state: room.state,
		requiresPassword: Boolean(room.password),
		ownerSeatId: room.ownerSeatId,
		config: structuredClone(room.config),
		configRevision: room.configRevision,
		seats: [...room.seats.values()].map(({ connectionId: _, recoveryDigest: __, ...seat }) => ({ ...seat })),
		...(room.pendingStart ? { pendingStart: { ...room.pendingStart } } : {}),
	};
}

function issueRecoveryCredential() {
	const token = randomBytes(32).toString("base64url");
	return { token, digest: digestRecoveryToken(token) };
}

function digestRecoveryToken(token: string): Buffer {
	return createHash("sha256").update(token, "utf8").digest();
}

function safeEqual(left: Buffer, right: Buffer): boolean {
	return left.length === right.length && timingSafeEqual(left, right);
}

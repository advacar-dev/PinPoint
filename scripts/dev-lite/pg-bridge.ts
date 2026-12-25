import { createServer, type Server, type Socket } from "node:net";
import type { PGlite } from "@electric-sql/pglite";

/**
 * Serves one PGlite database to many Postgres clients.
 *
 * PGlite is a single Postgres session, so clients take turns: a client owns the
 * database from its first message until the server reports it is outside a
 * transaction again. That is what a transaction pooler does, and it is how the
 * app connects in production. Session state (SET, temp tables, named prepared
 * statements) is shared between clients.
 */

const SSL_REQUEST = 80877103;
const GSS_REQUEST = 80877104;
const CANCEL_REQUEST = 80877102;
const SLOW_WAIT_MS = 3_000;

const code = (letter: string): number => letter.charCodeAt(0);
const PARSE = code("P");
const BIND = code("B");
const DESCRIBE = code("D");
const FLUSH = code("H");
const SYNC = code("S");
const TERMINATE = code("X");
const PARSE_COMPLETE = code("1");
const READY_FOR_QUERY = code("Z");
const ERROR_RESPONSE = code("E");
/** Messages that need an answer: everything before them is sent as one batch. */
const BATCH_ENDS = new Set(["Q", "S", "H", "c", "d", "f"].map(code));

/** Grants the database to one user at a time, in the order they asked. */
export class DatabaseLock {
  #tail: Promise<void> = Promise.resolve();
  readonly #onSlow: () => void;

  constructor(onSlow: () => void = () => undefined) {
    this.#onSlow = onSlow;
  }

  async acquire(): Promise<() => void> {
    let release: () => void = () => undefined;
    const previous = this.#tail;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    const timer = setTimeout(this.#onSlow, SLOW_WAIT_MS);
    await previous;
    clearTimeout(timer);
    return release;
  }
}

function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(5);
  header.write(type, 0, "latin1");
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

const READY_IDLE = message("Z", Buffer.from("I"));

function greeting(): Buffer {
  const parameters = {
    server_version: "17.5",
    server_encoding: "UTF8",
    client_encoding: "UTF8",
    DateStyle: "ISO, MDY",
    TimeZone: "UTC",
    integer_datetimes: "on",
    standard_conforming_strings: "on",
  };
  return Buffer.concat([
    message("R", Buffer.alloc(4)), // AuthenticationOk
    ...Object.entries(parameters).map(([key, value]) =>
      message("S", Buffer.from(`${key}\0${value}\0`))
    ),
    message("K", Buffer.alloc(8)),
    READY_IDLE,
  ]);
}

/** What a response says: did it fail, and what is the transaction status? */
function readResponse(out: Buffer): { failed: boolean; status: string | null } {
  let failed = false;
  let status: string | null = null;
  let offset = 0;
  while (offset + 5 <= out.length) {
    if (out[offset] === ERROR_RESPONSE) failed = true;
    if (out[offset] === READY_FOR_QUERY) {
      status = out.toString("latin1", offset + 5, offset + 6);
    }
    offset += 1 + out.readInt32BE(offset + 1);
  }
  return { failed, status };
}

const isUnnamedParse = (msg: Buffer): boolean =>
  msg[0] === PARSE && msg[5] === 0;

class ClientConnection {
  readonly #pg: PGlite;
  readonly #lock: DatabaseLock;
  readonly #socket: Socket;
  #input: Buffer = Buffer.alloc(0);
  #started = false;
  #closed = false;
  #batch: Buffer[] = [];
  #work: Promise<void> = Promise.resolve();
  /** Set while this client owns the database. */
  #release: (() => void) | null = null;
  /** The Parse to repeat before a Bind; see #run. */
  #replay: Buffer | null = null;
  /** After an error Postgres ignores everything up to the next Sync. */
  #discarding = false;

  constructor(pg: PGlite, lock: DatabaseLock, socket: Socket) {
    this.#pg = pg;
    this.#lock = lock;
    this.#socket = socket;
    socket.on("data", (chunk: Buffer) => {
      this.#input = Buffer.concat([this.#input, chunk]);
      this.#readInput();
    });
    socket.on("error", () => undefined); // "close" always follows
    socket.on("close", () => {
      this.#closed = true;
      this.#enqueue(() => this.#abandon());
    });
  }

  #enqueue(step: () => Promise<void>): void {
    this.#work = this.#work.then(step).catch((error: unknown) => {
      console.error("[dev:lite] database bridge error:", error);
      this.#socket.destroy();
    });
  }

  #readInput(): void {
    for (;;) {
      const headerLength = this.#started ? 1 : 0;
      if (this.#input.length < headerLength + 4) return;
      const length = headerLength + this.#input.readInt32BE(headerLength);
      if (this.#input.length < length) return;
      const msg = Buffer.from(this.#input.subarray(0, length));
      this.#input = this.#input.subarray(length);
      if (this.#started) this.#receive(msg);
      else this.#startup(msg);
    }
  }

  #startup(msg: Buffer): void {
    const request = msg.readInt32BE(4);
    if (request === SSL_REQUEST || request === GSS_REQUEST) {
      this.#socket.write("N");
    } else if (request === CANCEL_REQUEST) {
      this.#socket.end();
    } else {
      this.#started = true;
      this.#socket.write(greeting());
    }
  }

  #receive(msg: Buffer): void {
    const type = msg[0] ?? 0;
    if (type === TERMINATE) {
      this.#socket.end();
      return;
    }
    this.#batch.push(msg);
    if (BATCH_ENDS.has(type)) {
      const batch = this.#batch;
      this.#batch = [];
      this.#enqueue(() => this.#run(batch, type));
    }
  }

  /**
   * postgres.js sends Parse + Describe + Flush, then may look up types on a
   * SECOND connection before it sends Bind. Holding the database across that
   * gap would deadlock. So outside a transaction a describe step is closed with
   * our own Sync, the database is released, and the Parse is repeated in front
   * of the later Bind (another client may have replaced the unnamed statement).
   */
  async #run(batch: Buffer[], endType: number): Promise<void> {
    if (this.#discarding) {
      if (endType !== SYNC) return;
      this.#discarding = false;
      this.#write(READY_IDLE);
      return;
    }

    const alreadyOwned = this.#release !== null;
    if (!alreadyOwned) this.#release = await this.#lock.acquire();
    if (this.#closed && !alreadyOwned) {
      this.#giveBack(); // the client gave up while it waited
      return;
    }

    const has = (type: number): boolean => batch.some((m) => m[0] === type);
    const describeStep = !alreadyOwned && endType === FLUSH && !has(BIND);
    const replay =
      !alreadyOwned && !has(PARSE) && (has(BIND) || has(DESCRIBE))
        ? this.#replay
        : null;

    let out = Buffer.from(
      await this.#pg.execProtocolRaw(
        Buffer.concat([
          ...(replay ? [replay] : []),
          ...batch,
          ...(describeStep ? [message("S")] : []),
        ])
      )
    );
    const { failed, status } = readResponse(out);
    if (replay && out[0] === PARSE_COMPLETE) out = out.subarray(5);

    if (describeStep) {
      out = out.subarray(0, out.length - READY_IDLE.length);
      this.#discarding = failed;
      const parse = batch.findLast(isUnnamedParse);
      if (failed) this.#replay = null;
      else if (parse) this.#replay = parse;
    } else {
      this.#replay = null;
    }
    if (status === "I") this.#giveBack();
    this.#write(out);
  }

  /** The client disconnected: undo whatever it left open. */
  async #abandon(): Promise<void> {
    if (this.#release === null) return;
    try {
      await this.#pg.execProtocolRaw(
        Buffer.concat([message("S"), message("Q", Buffer.from("ROLLBACK\0"))])
      );
    } finally {
      this.#giveBack();
    }
  }

  #giveBack(): void {
    this.#release?.();
    this.#release = null;
  }

  #write(out: Buffer): void {
    if (!this.#closed && out.length > 0) this.#socket.write(out);
  }
}

export function createPgBridge(pg: PGlite, lock: DatabaseLock): Server {
  return createServer((socket) => {
    socket.setNoDelay(true);
    new ClientConnection(pg, lock, socket);
  });
}

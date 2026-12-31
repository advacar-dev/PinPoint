import { createServer, type Server, type Socket } from "node:net";

/** Just enough SMTP to accept the app's own mail in place of Mailpit. */

export interface ReceivedMail {
  to: string;
  subject: string;
  body: string;
}

const decodeQuotedPrintable = (text: string): Buffer =>
  Buffer.from(
    text
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-F]{2})/gi, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
      ),
    "latin1"
  );

/** RFC 2047 encoded words, which nodemailer uses for non-ASCII subjects. */
function decodeHeader(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(
      /=\?utf-8\?([bq])\?([^?]*)\?=/gi,
      (_, encoding: string, text: string) =>
        encoding.toLowerCase() === "b"
          ? Buffer.from(text, "base64").toString()
          : decodeQuotedPrintable(text.replace(/_/g, " ")).toString()
    );
}

export function parseMail(raw: string): ReceivedMail {
  const split = raw.indexOf("\r\n\r\n");
  const head = split === -1 ? raw : raw.slice(0, split);
  const content = split === -1 ? "" : raw.slice(split + 4);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers.set(
        line.slice(0, colon).toLowerCase(),
        line.slice(colon + 1).trim()
      );
    }
  }
  const encoding = headers.get("content-transfer-encoding")?.toLowerCase();
  const body =
    encoding === "base64"
      ? Buffer.from(content, "base64")
      : encoding === "quoted-printable"
        ? decodeQuotedPrintable(content)
        : Buffer.from(content, "latin1");
  return {
    to: decodeHeader(headers.get("to") ?? ""),
    subject: decodeHeader(headers.get("subject") ?? ""),
    body: body.toString("utf8"),
  };
}

function serve(socket: Socket, onMail: (mail: ReceivedMail) => void): void {
  let input = "";
  let inData = false;
  const reply = (line: string): void => void socket.write(`${line}\r\n`);

  socket.setEncoding("latin1");
  socket.on("error", () => undefined);
  socket.on("data", (chunk) => {
    input += chunk.toString();
    for (;;) {
      if (inData) {
        // The leading CRLF of the terminator may be the end of the DATA line.
        const end = input.startsWith(".\r\n") ? 0 : input.indexOf("\r\n.\r\n");
        if (end === -1) return;
        const raw = input.slice(0, end).replace(/^\.\./gm, ".");
        input = input.slice(end === 0 ? 3 : end + 5);
        inData = false;
        try {
          onMail(parseMail(raw));
          reply("250 OK");
        } catch (error) {
          console.error("[dev:lite] could not store an email:", error);
          reply("451 Could not store the message");
        }
        continue;
      }
      const newline = input.indexOf("\r\n");
      if (newline === -1) return;
      const verb = input.slice(0, newline).split(" ")[0]?.toUpperCase() ?? "";
      input = input.slice(newline + 2);
      if (verb === "DATA") {
        inData = true;
        reply("354 End data with <CR><LF>.<CR><LF>");
      } else if (verb === "QUIT") {
        reply("221 Bye");
        socket.end();
      } else if (
        ["EHLO", "HELO", "MAIL", "RCPT", "RSET", "NOOP"].includes(verb)
      ) {
        reply("250 OK");
      } else {
        reply("502 Not implemented");
      }
    }
  });
  reply("220 pinpoint-dev-lite ESMTP");
}

export function createMailSink(onMail: (mail: ReceivedMail) => void): Server {
  return createServer((socket) => {
    serve(socket, onMail);
  });
}

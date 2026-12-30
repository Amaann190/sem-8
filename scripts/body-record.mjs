// Records what clients send: one line of JSON for each POST, PUT and PATCH request that a Node server answers.
// scripts/body-check.mjs then compares the recording with the generated schemas. Nothing in the server changes.
//
// Load it into every Node process of a test run, the demo seed or a server (a space in the path is written %20):
//   BODY_RECORD_FILE=<file outside the repo> NODE_OPTIONS="--import file:///C:/<repo>/scripts/body-record.mjs" <command>
// Without BODY_RECORD_FILE it does nothing. Several processes may write to the same file.
//
// Never use it on a real database: the file holds request bodies. Text under names like "password" and "token" is
// replaced by stars, everything else is kept as it was sent. Delete the file after use.
//
// Fields of a line: m method, u address, s status, b body (missing when there was none), x the reason why a body could
// not be written as JSON, c the error code of a 400 answer (the only thing read from an answer), f who ran the server.
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";

const METHODS = new Set(["POST", "PUT", "PATCH"]);
const SECRET_NAME = /password|secret|token|api_?key/i;

/** Same type and length, so a schema judges it as it would judge the real value. */
const hideSecrets = (name, value) => (typeof value === "string" && SECRET_NAME.test(name) ? "*".repeat(value.length) : value);

/** The test file in a vitest worker, else the script that was started. */
function sender() {
  const testFile = globalThis.__vitest_worker__?.filepath;
  if (testFile) return relative(process.cwd(), testFile).replaceAll("\\", "/");
  return process.argv[1] ? basename(process.argv[1]) : undefined;
}

function errorCode(chunk) {
  try {
    const answer = JSON.parse(String(chunk));
    const code = answer.error?.code ?? answer.code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined; // not a JSON answer
  }
}

if (process.env.BODY_RECORD_FILE) {
  const file = resolve(process.env.BODY_RECORD_FILE);
  const codes = new WeakMap();
  let warned = false;

  // An error in a subscriber would stop the server, so nothing may leave these functions.
  const safely = (action) => {
    try {
      action();
    } catch (err) {
      if (!warned) console.error(`[body-record] cannot record to ${file}: ${err?.message}`);
      warned = true;
    }
  };

  safely(() => mkdirSync(dirname(file), { recursive: true }));

  subscribe("http.server.request.start", ({ request, response }) => safely(() => {
    if (!METHODS.has(request.method)) return;
    const end = response.end;
    response.end = function (...args) {
      if (this.statusCode === 400) codes.set(this, errorCode(args[0]));
      return end.apply(this, args);
    };
  }));

  // Express leaves `originalUrl` and the parsed `body` on the request.
  subscribe("http.server.response.finish", ({ request, response }) => safely(() => {
    if (!METHODS.has(request.method)) return;
    const line = { m: request.method, u: request.originalUrl ?? request.url, s: response.statusCode, c: codes.get(response), f: sender() };
    let text;
    try {
      text = JSON.stringify({ ...line, b: request.body }, hideSecrets);
    } catch (err) {
      text = JSON.stringify({ ...line, x: String(err?.message).split("\n")[0] });
    }
    appendFileSync(file, `${text}\n`); // one write for the whole line, so lines of several processes never mix
  }));
}

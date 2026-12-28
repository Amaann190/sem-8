import type { Pool } from "pg";
import type { Random } from "./values";

export interface DemoUser {
  /** Short name used by the seed code, for example "pc" or "designer". */
  key: string;
  id: string;
  email: string;
  name: string;
  role: string;
  tokenVersion: number;
}

export interface Client {
  id: string;
  name: string;
  /** Contact person at the client. */
  contact: string;
  state: string;
  status: string;
}

export interface Api {
  get(path: string): Promise<any>;
  post(path: string, body?: unknown): Promise<any>;
  put(path: string, body: unknown): Promise<any>;
  patch(path: string, body: unknown): Promise<any>;
  /** Uploads a file the way the web app does (POST /uploads, field "file") and returns the URL to store. */
  upload(name: string, type: string, data: Buffer): Promise<string>;
}

export interface Context {
  /** Direct database access. Only for history the API cannot write; every use says why. */
  pool: Pool;
  random: Random;
  /** Today's date in India (YYYY-MM-DD). */
  today: string;
  users: Map<string, DemoUser>;
  clients: Client[];
  /** Projects by a short key. */
  projects: Map<string, { id: string; clientId: string }>;
  vendors: Map<string, { id: string; gstin: string }>;
  /** Client portal and calendar share paths, printed at the end. */
  links: { portal?: string; calendar?: string };
  /** An API client signed in as this demo user. */
  as(key: string): Api;
  /** Calls a public endpoint without signing in. */
  anonymous: Api;
  /** The id of a demo user. */
  id(key: string): string;
}

/** A small HTTP client for the in-process API. A failed call stops the seed with the request and the response. */
export function createApi(baseUrl: string, authorization: () => string | null): Api {
  async function call(method: string, path: string, body?: unknown): Promise<any> {
    const token = authorization();
    const form = body instanceof FormData ? body : null;
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        // fetch sets the multipart header of a form itself.
        ...(body === undefined || form ? {} : { "Content-Type": "application/json" }),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
    }
    return text ? JSON.parse(text) : null;
  }
  return {
    get: (path) => call("GET", path),
    post: (path, body = {}) => call("POST", path, body),
    put: (path, body) => call("PUT", path, body),
    patch: (path, body) => call("PATCH", path, body),
    upload: async (name, type, data) => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(data)], { type }), name);
      return (await call("POST", "/uploads", form)).url;
    },
  };
}

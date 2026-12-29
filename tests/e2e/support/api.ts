import { baseUrl, password } from "./run-info";
import { PEOPLE, type PersonKey } from "./people";

/** One call to the API of the run. `path` starts after /api: "/tasks". A status of 400 or more throws. */
export interface Api {
  get(path: string): Promise<any>;
  post(path: string, body?: unknown): Promise<any>;
  put(path: string, body: unknown): Promise<any>;
  patch(path: string, body: unknown): Promise<any>;
  delete(path: string): Promise<any>;
  /** Uploads a file the way the web app does and returns its address, for example for `assetsLink`. */
  upload(name?: string, type?: string, data?: Buffer): Promise<string>;
}

/** A 1x1 PNG. */
export const SMALL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function createApi(token: string | null): Api {
  async function call(method: string, path: string, body?: unknown): Promise<any> {
    const form = body instanceof FormData ? body : null;
    const response = await fetch(`${baseUrl()}/api${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        // fetch sets the multipart header of a form itself.
        ...(body === undefined || form ? {} : { "Content-Type": "application/json" }),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} /api${path} answered ${response.status}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : null;
  }
  return {
    get: (path) => call("GET", path),
    post: (path, body = {}) => call("POST", path, body),
    put: (path, body) => call("PUT", path, body),
    patch: (path, body) => call("PATCH", path, body),
    delete: (path) => call("DELETE", path),
    upload: async (name = "picture.png", type = "image/png", data = SMALL_PNG) => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(data)], { type }), name);
      return (await call("POST", "/uploads", form)).url;
    },
  };
}

/** The API without signing in, for the /public routes. */
export const anonymousApi = (): Api => createApi(null);

/**
 * Signs in as this person and returns the API with their token, to arrange or check data. The token lasts 15 minutes.
 * It is a session of its own: a browser that is signed in as the same person is not touched.
 */
export async function apiAs(key: PersonKey): Promise<Api> {
  const { token } = await anonymousApi().post("/auth/login", { email: PEOPLE[key].email, password: password() });
  return createApi(token);
}

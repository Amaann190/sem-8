import path from "path";

/**
 * Where uploaded files live. One place so the upload routes, the static handler and `npm run files:migrate`
 * agree. A single server with a persistent disk is the supported deployment (see docs/deployment.md, "Scaling").
 */
export function resolveUploadsDir(): string {
  return process.env.UPLOADS_DIR || (process.env.VERCEL ? "/tmp/uploads" : path.resolve(process.cwd(), "uploads"));
}

import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { bearer, createUser } from "./helpers";

describe("security: uploads (4.3)", () => {
  it("rejects SVG and HTML uploads (by extension and by MIME)", async () => {
    const user = await createUser();
    const cases: Array<[string, string, string]> = [
      ["evil.svg", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`],
      ["evil.html", "text/html", `<script>alert(1)</script>`],
      ["evil.htm", "text/plain", `<script>alert(1)</script>`],
      ["evil.png", "text/html", `<script>alert(1)</script>`],
      ["evil.js", "application/javascript", `alert(1)`],
      ["evil.xml", "text/xml", `<x/>`],
    ];
    for (const [name, type, body] of cases) {
      const res = await request(app)
        .post("/api/uploads")
        .set(bearer(user.token))
        .attach("file", Buffer.from(body), { filename: name, contentType: type });
      expect(res.status, name).toBe(415);
    }
  });

  it("serves an allowed upload with nosniff + sandbox CSP, as an attachment for non-media types", async () => {
    const user = await createUser();
    const up = await request(app)
      .post("/api/uploads")
      .set(bearer(user.token))
      .attach("file", Buffer.from("hello,world\n1,2\n"), { filename: "report.csv", contentType: "text/csv" });
    expect(up.status).toBe(201);
    expect(up.body.filename).toMatch(/^[0-9a-f-]{20,}\.csv$/);

    const res = await request(app).get(up.body.url);
    expect(res.status).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toMatch(/sandbox/);
    expect(res.headers["content-disposition"]).toMatch(/^attachment/);
  });

  it("stores files under a random name and ignores a malicious original name", async () => {
    const user = await createUser();
    const up = await request(app)
      .post("/api/uploads")
      .set(bearer(user.token))
      .attach("file", Buffer.from("x"), { filename: "../../etc/passwd.txt", contentType: "text/plain" });
    expect(up.status).toBe(201);
    expect(up.body.filename).not.toContain("passwd");
    expect(up.body.filename).not.toContain("..");
  });

  it("uploads require authentication", async () => {
    const res = await request(app)
      .post("/api/uploads")
      .attach("file", Buffer.from("x"), { filename: "a.txt", contentType: "text/plain" });
    expect(res.status).toBe(401);
  });
});

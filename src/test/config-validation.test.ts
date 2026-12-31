import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { parseEnv } from "node:util";

const read = (path: string): string =>
  readFileSync(join(process.cwd(), path), "utf-8");

describe("Configuration Validation", () => {
  it("shares one Supabase config that fixes no ports", () => {
    const config = read("supabase/config.toml");

    // Every checkout runs its own stack from this file; one fixed port would
    // make the second one fail to start.
    expect(config).not.toMatch(/^[a-z0-9_]*port\s*=/m);
    expect(config).toMatch(/\[experimental\.stack\]\nenabled = true/);
    expect(config).toContain('"http://localhost:*/**"');
  });

  it("leaves the stack's addresses out of .env.example", () => {
    // `pnpm supabase:start` writes them, and a stale default would point the
    // app at a port nothing listens on.
    const env = parseEnv(read(".env.example"));

    expect(env.POSTGRES_URL).toBeUndefined();
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(read("supabase/config.toml")).toContain(
      `site_url = "${env.NEXT_PUBLIC_SITE_URL}"`
    );
  });
});

import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { parseEnv } from "node:util";

describe("Configuration Validation", () => {
  it("should have default port redirect URLs in config.toml.template", () => {
    // Template uses default port 3000. Worktree-specific ports are
    // substituted by scripts/worktree_setup.py at post-checkout time.
    const configPath = join(process.cwd(), "supabase/config.toml.template");
    const configContent = readFileSync(configPath, "utf-8");

    const redirectMatch = /additional_redirect_urls = \[([\s\S]*?)\]/.exec(
      configContent
    );
    expect(redirectMatch).toBeTruthy();

    const redirectStr = redirectMatch?.[1] ?? "";

    expect(redirectStr).toContain('http://localhost:3000"');
    expect(redirectStr).toContain("http://localhost:3000/*");
    expect(redirectStr).toContain("http://localhost:3000/auth/callback");
  });

  it("should point .env.example at the ports in config.toml.template", () => {
    // The README copies .env.example to .env.local unedited, and a plain clone
    // starts Supabase from the template, so the two must agree.
    const read = (path: string): string =>
      readFileSync(join(process.cwd(), path), "utf-8");
    const env = parseEnv(read(".env.example"));
    const config = read("supabase/config.toml.template");
    const port = (section: string, key = "port"): string | undefined =>
      new RegExp(
        `^\\[${section}\\]\\n(?:(?!\\[).*\\n)*?${key} = (\\d+)$`,
        "m"
      ).exec(config)?.[1];

    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe(
      `http://localhost:${port("api")}`
    );
    const db = `postgresql://postgres:postgres@localhost:${port("db")}/postgres`;
    expect(env.POSTGRES_URL).toBe(db);
    expect(env.POSTGRES_URL_NON_POOLING).toBe(db);
    expect(env.POSTGRES_POOLER_URL).toContain(
      `@localhost:${port("db\\.pooler")}/`
    );
    expect(env.MAILPIT_PORT).toBe(port("local_smtp"));
    expect(env.MAILPIT_SMTP_PORT).toBe(port("local_smtp", "smtp_port"));
    expect(config).toContain(`site_url = "${env.NEXT_PUBLIC_SITE_URL}"`);
    expect(env.PORT).toBe("3000");
  });
});

import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parse } from "dotenv";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");

const rawArgs = process.argv.slice(2);
const useProdDb = rawArgs.includes("--prod-db");
const forwardedArgs = rawArgs.filter((arg) => arg !== "--prod-db");

const childEnv = { ...process.env };

if (useProdDb) {
  const prodEnvPath = path.resolve(process.cwd(), ".env.prod.local");

  if (!fs.existsSync(prodEnvPath)) {
    console.error(
      [
        "",
        "Missing .env.prod.local — cannot start local dev against the production database.",
        "",
        "Create .env.prod.local in the project root with your production DATABASE_URL, e.g.:",
        '  DATABASE_URL="postgresql://..."',
        "",
        "Copy the pooled DATABASE_URL from your Neon dashboard",
        "(or Vercel -> Storage -> neon-lime-ball -> Open in Neon -> Connection string).",
        "Note: Vercel stores DATABASE_URL as a Production Secret, so `vercel env pull` will not return it.",
        "",
        "Important: name the file .env.prod.local (NOT .env.production.local),",
        "because Next.js automatically loads .env.production.local during builds.",
        "",
      ].join("\n")
    );
    process.exit(1);
  }

  const parsed = parse(fs.readFileSync(prodEnvPath, "utf8"));
  const dbUrl = parsed.DATABASE_URL?.trim();

  if (!dbUrl) {
    console.error(
      "Error: .env.prod.local was found, but DATABASE_URL is missing or empty."
    );
    process.exit(1);
  }

  Object.assign(childEnv, parsed);

  let dbHost = "";
  try {
    dbHost = new URL(dbUrl).hostname;
  } catch {
    // Omit hostname if DATABASE_URL cannot be parsed by URL.
  }

  childEnv.NEXT_PUBLIC_LOCAL_PROD_DB = "1";
  if (dbHost) {
    childEnv.NEXT_PUBLIC_LOCAL_PROD_DB_HOST = dbHost;
  } else {
    delete childEnv.NEXT_PUBLIC_LOCAL_PROD_DB_HOST;
  }

  console.warn(
    [
      "",
      "============================================================",
      "WARNING: LOCAL DEV CONNECTED TO PRODUCTION DATABASE",
      `Source: .env.prod.local${dbHost ? ` (${dbHost})` : ""}`,
      "All reads and writes will affect LIVE production data.",
      "============================================================",
      "",
    ].join("\n")
  );
} else {
  delete childEnv.NEXT_PUBLIC_LOCAL_PROD_DB;
  delete childEnv.NEXT_PUBLIC_LOCAL_PROD_DB_HOST;
}

const child = spawn(process.execPath, [nextBin, "dev", ...forwardedArgs], {
  stdio: "inherit",
  env: childEnv,
});

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};

process.on("SIGINT", () => forwardSignal("SIGINT"));
process.on("SIGTERM", () => forwardSignal("SIGTERM"));

child.on("error", (err) => {
  console.error("Failed to start Next.js dev server:", err.message);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});

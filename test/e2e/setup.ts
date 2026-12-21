// Shared bun:test lifecycle: one browser per spec file, fresh tabs per test.
import { afterAll, afterEach, beforeAll } from "bun:test";
import { launch, type Env } from "./harness";

/** Launches the browser for the file; returns an accessor for the live env. */
export function useEnv(): () => Env {
  let env: Env | undefined;
  beforeAll(async () => {
    env = await launch();
  });
  afterEach(async () => {
    await env?.closePages();
  });
  afterAll(async () => {
    await env?.close();
  });
  return () => {
    if (!env) throw new Error("browser is not running");
    return env;
  };
}

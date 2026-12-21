import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "vimiumlike-install-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const target = join(root, "data home", "vimiumlike");

/** Installs a stand-in for the build `id` and returns the version the browser sees. */
async function install(id: string): Promise<string> {
  const source = join(root, id);
  await Bun.write(join(source, "content.js"), id);
  await Bun.write(join(source, `background-${id}.js`), id);
  await Bun.write(join(source, "manifest.json"), JSON.stringify({ version: "0.1", version_name: id }));
  await Bun.$`bash ${join(import.meta.dir, "install.sh")} ${source} ${target}`;
  expect((await readdir(target)).sort()).toEqual([`background-${id}.js`, "content.js", "manifest.json"]);
  expect(await Bun.file(join(target, "content.js")).text()).toBe(id);
  const manifest: { version: string; version_name: string } = await Bun.file(join(target, "manifest.json")).json();
  expect(manifest.version_name).toBe(id);
  return manifest.version;
}

test("every change of build gets a new version, also on the way back to an earlier build", async () => {
  const versions = [await install("a"), await install("b"), await install("a")];
  expect(new Set(versions).size).toBe(3);
  for (const version of versions) for (const part of version.split(".")) expect(Number(part)).toBeLessThan(65536);
});

test("the build that is there already is left alone", async () => {
  const version = await install("c");
  const { mtimeMs } = await stat(join(target, "content.js"));
  expect(await install("c")).toBe(version);
  expect((await stat(join(target, "content.js"))).mtimeMs).toBe(mtimeMs);
});

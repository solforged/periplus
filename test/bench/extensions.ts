// Chrome Web Store builds of the extensions we compare against, unpacked into .cache/bench-extensions/.
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface StoreExtension {
  name: string;
  /** Chrome Web Store extension id. */
  id: string;
}

export const STORE_EXTENSIONS: StoreExtension[] = [
  { name: "vimium", id: "dbepggeogbaibhgnhhndojpepiihcmeb" },
  { name: "surfingkeys", id: "gfbliohnnapiefjpjlpjnehglfpaknnc" },
  { name: "vimium-c", id: "hfjbmagddngcpeloejdejnfgbamkjaeg" },
];

export interface UnpackedExtension {
  name: string;
  version: string;
  dir: string;
  manifestVersion: number;
}

const CACHE = join(import.meta.dir, "..", "..", ".cache", "bench-extensions");

/** Offset of the zip archive inside a CRX2/CRX3 file. */
function zipOffset(crx: Uint8Array): number {
  const view = new DataView(crx.buffer, crx.byteOffset, crx.byteLength);
  if (new TextDecoder().decode(crx.subarray(0, 4)) !== "Cr24") throw new Error("not a CRX file");
  const version = view.getUint32(4, true);
  if (version === 3) return 12 + view.getUint32(8, true);
  if (version === 2) return 16 + view.getUint32(8, true) + view.getUint32(12, true);
  throw new Error(`unsupported CRX version ${version}`);
}

async function readManifest(dir: string): Promise<{ version: string; manifest_version: number }> {
  return Bun.file(join(dir, "manifest.json")).json();
}

async function download({ name, id }: StoreExtension): Promise<UnpackedExtension> {
  const url = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=158.0&acceptformat=crx2,crx3&x=id%3D${id}%26uc`;
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${name}: download failed with HTTP ${response.status}`);
  const crx = new Uint8Array(await response.arrayBuffer());
  const scratch = await mkdtemp(join(tmpdir(), `bench-${name}-`));
  try {
    const zip = join(scratch, "extension.zip");
    await Bun.write(zip, crx.subarray(zipOffset(crx)));
    const staging = join(scratch, "unpacked");
    await mkdir(staging);
    const unzip = Bun.spawn(["unzip", "-q", "-o", zip, "-d", staging], { stdout: "inherit", stderr: "inherit" });
    if ((await unzip.exited) !== 0) throw new Error(`${name}: unzip failed`);
    await rm(join(staging, "_metadata"), { recursive: true, force: true });
    const { version, manifest_version } = await readManifest(staging);
    const dir = join(CACHE, `${name}-${version}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(CACHE, { recursive: true });
    await Bun.spawn(["cp", "-R", staging, dir]).exited;
    return { name, version, dir, manifestVersion: manifest_version };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The cached unpacked build, downloading it first if there is none (or BENCH_REFRESH=1). */
export async function ensureExtension(ext: StoreExtension): Promise<UnpackedExtension> {
  if (process.env.BENCH_REFRESH !== "1") {
    const cached = (await readdir(CACHE).catch(() => [] as string[])).filter((d) => d.startsWith(`${ext.name}-`) && /^\d/.test(d.slice(ext.name.length + 1))).sort();
    const latest = cached.at(-1);
    if (latest) {
      const dir = join(CACHE, latest);
      const { version, manifest_version } = await readManifest(dir);
      return { name: ext.name, version, dir, manifestVersion: manifest_version };
    }
  }
  return download(ext);
}

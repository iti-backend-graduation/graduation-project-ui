import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve("dist");
await mkdir(output, { recursive: true });

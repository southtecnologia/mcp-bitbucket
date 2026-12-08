import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Compilado em dist/test/ → fixtures ficam em <raiz>/test/fixtures.
export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const fixture = (nome: string) => readFileSync(join(RAIZ, "test", "fixtures", nome), "utf8");
export const fixtureJson = <T = unknown>(nome: string) => JSON.parse(fixture(nome)) as T;

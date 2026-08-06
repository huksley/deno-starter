// Post-build fix for the Nitro `deno_server` output.
//
// Nitro bundles some traced deps (e.g. `@aws-crypto/crc32`, pulled in by
// `@aws-sdk/client-s3`) while keeping their Node built-in imports as bare
// specifiers like `import { Buffer } from "buffer"`. Because `.output/server`
// ships its own `package.json` + `node_modules`, Deno resolves those files with
// Node resolution and rejects the bare specifier with:
//
//   TypeError: Import "buffer" not a dependency
//   hint: add a "node:" prefix (ex. "node:buffer")
//
// Rewrite any bare built-in specifier in the emitted server modules to its
// `node:` form so Deno resolves them natively.

import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../.output/server/", import.meta.url));
const builtins = builtinModules.filter((name) => !name.startsWith("node:"));
// Match `from "buffer"` / `import "buffer"` / `require("buffer")` for a bare
// built-in name only (not `node:buffer`, not a subpath like `buffer/foo`).
const pattern = new RegExp(
  `(from\\s*|import\\s*|require\\(\\s*)(["'])(${builtins.join("|")})\\2`,
  "g",
);

async function* walk(dir: string): AsyncGenerator<string> {
  for await (const entry of Deno.readDir(dir)) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory) {
      // Only Nitro's own bundled chunks need the rewrite. Traced packages under
      // node_modules resolve bare built-ins fine via Deno's Node compat, and
      // some ship polyfills named like built-ins — leave them untouched.
      if (entry.name === "node_modules") continue;
      yield* walk(path);
    } else if (entry.isFile && /\.(mjs|js)$/.test(entry.name)) {
      yield path;
    }
  }
}

let filesChanged = 0;
let importsRewritten = 0;

for await (const path of walk(serverDir)) {
  const source = await Deno.readTextFile(path);
  let count = 0;
  const next = source.replace(pattern, (_m, head, quote, name) => {
    count++;
    return `${head}${quote}node:${name}${quote}`;
  });
  if (count > 0) {
    await Deno.writeTextFile(path, next);
    filesChanged++;
    importsRewritten += count;
  }
}

console.info(
  `fix-node-builtins: rewrote ${importsRewritten} import(s) across ${filesChanged} file(s)`,
);

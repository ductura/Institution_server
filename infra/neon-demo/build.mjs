import { buildServer } from "../../scripts/build/server.ts";
import { resolve } from "node:path";
const dir = import.meta.dirname;
let selected = false;
await buildServer(resolve(dir, "../.."), "dist/neon-demo/server.js", [
  {
    name: "isolated-neon-demo",
    setup(build) {
      build.onResolve({ filter: /^\.\/evidence-deps\.ts$/ }, (args) => {
        if (resolve(args.importer) !== resolve(dir, "../../server/http/index.ts")) return;
        selected = true;
        return { path: resolve(dir, "entry.ts") };
      });
    },
  },
]);
if (!selected) throw Error("Demo entry was not bundled");

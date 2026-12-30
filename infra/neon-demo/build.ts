import { buildServer } from "../../scripts/build/index.ts";
import { resolve } from "node:path";
import { requireDemoSource } from "./source-pin.ts";

requireDemoSource();
const dir = import.meta.dirname;
let selected = false;
await buildServer(resolve(dir, "../.."), "dist/neon-demo/server.js", [
  {
    name: "isolated-neon-demo",
    setup(build) {
      build.onResolve({ filter: /^\.\/http\/index\.ts$/ }, (args) => {
        if (resolve(args.importer) !== resolve(dir, "../../server/server.ts")) return;
        selected = true;
        return { path: resolve(dir, "entry.ts") };
      });
    },
  },
]);
if (!selected) throw Error("Demo entry was not bundled");

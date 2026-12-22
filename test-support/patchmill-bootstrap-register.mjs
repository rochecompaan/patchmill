import { registerHooks } from "node:module";
import { resolve } from "./patchmill-bootstrap-loader.mjs";

registerHooks({ resolve });

import { defineConfig } from "wxt";
import tailwindcss from "@tailwindcss/vite";
import { originMatchPattern } from "./lib/match-pattern";
import {
  BANNER_PAGES,
  DARS_PAGES,
  SELF_SERVICE_PAGES,
} from "./lib/temple-urls";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // WXT's reload server starts its search at 3000, the website's port.
  dev: { server: { port: 3100 } },
  // A function so .env files are loaded before WXT_API_ORIGIN is read.
  manifest: () => ({
    name: "BetterSSB",
    description:
      "Ratings, seats and auto-register for Temple University's Self-Service Banner. Independent; not affiliated with Temple or Ellucian.",
    permissions: ["storage", "alarms", "notifications", "power"],
    host_permissions: [
      BANNER_PAGES,
      SELF_SERVICE_PAGES,
      DARS_PAGES,
      originMatchPattern(import.meta.env.WXT_API_ORIGIN),
    ],
  }),
  vite: () => ({
    plugins: [tailwindcss()],
  }),
});

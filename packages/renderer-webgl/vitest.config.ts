import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// The browser is kept in node_modules (installed with PLAYWRIGHT_BROWSERS_PATH=0), so that the tests run from any
// terminal. WebGL runs there on the processor (SwiftShader).
process.env["PLAYWRIGHT_BROWSERS_PATH"] = "0";

export default defineConfig({
  test: {
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } }),
      instances: [{ browser: "chromium" }],
    },
  },
});

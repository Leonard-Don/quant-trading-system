import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const backendTarget = process.env.QTS_DEV_API_TARGET || "http://127.0.0.1:8000";

// Vite config for the quant-trading-system frontend.
// Replaces react-scripts (CRA, deprecated). Build output stays at
// `build/` so existing CI / start_system.sh references keep working.
export default defineConfig({
  // plugin-react: app code lives in .jsx; tests under src/__tests__ keep
  // a .js extension by team convention but contain JSX (e.g. vi.mock
  // factories returning <div>…</div>). Include those in the JSX transform.
  plugins: [react({ include: /\.(jsx|tsx|mdx)$|\/__tests__\/.*\.js$/ }), tailwindcss()],
  oxc: {
    // Match plugin-react's include so Oxc parses the same set as JSX.
    // App-level .js files no longer need this.
    include: /\.jsx$|\/__tests__\/.*\.js$/,
    exclude: [],
    lang: "jsx",
  },
  // Local dev port matches what start_system.sh / e2e expect.
  server: {
    port: Number(process.env.QTS_DEV_FRONTEND_PORT || 3000),
    strictPort: true,
    // CRA's `proxy` field in package.json is replaced by explicit proxy here.
    // Both /api/* HTTP and /ws/* WebSocket upgrade through the same backend.
    proxy: {
      "/api": {
        target: backendTarget,
        changeOrigin: true,
      },
      "/ws": {
        target: backendTarget.replace(/^http/, "ws"),
        ws: true,
      },
    },
  },
  build: {
    // Keep CRA's default output dir so deployment / Nginx configs need no change.
    outDir: "build",
    sourcemap: true,
    rollupOptions: {
      output: {
        // Split the heavy, rarely-changing vendor libs out of the app entry
        // chunk into long-cacheable bundles. App code churns on every deploy;
        // react/antd/recharts do not — so a returning user re-downloads only
        // the small app chunk, and these load in parallel. Also clears the
        // single >500 kB entry chunk the default config produced.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          // Only carve out two clean, non-cyclic groups; everything else (recharts,
          // d3, lightweight-charts, misc) is left to Rollup's default algorithm so
          // its lazy route/shared chunks — and the isolated CandlestickChart chunk —
          // are preserved and no first-load regression is introduced.
          //
          // React ecosystem is a pure leaf (imports nothing app-side), so isolating
          // it can't create a cycle. The whole React runtime stays together because
          // antd/recharts import react-is at module-init; a foreign-chunk react-is
          // is what previously dead-locked the mount.
          if (/[\\/](react|react-dom|react-is|scheduler|prop-types|use-sync-external-store|object-assign)[\\/]/.test(id))
            return "react-vendor";
          // Keep ALL of antd's family (antd + @ant-design/* + rc-*) in one chunk so
          // antd<->icons / antd<->rc never split across chunks (that was a cycle).
          if (id.includes("antd") || id.includes("@ant-design") || /[\\/]rc-[a-z-]+[\\/]/.test(id))
            return "antd-vendor";
          return undefined;
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
    extensions: [".mjs", ".js", ".jsx", ".ts", ".tsx", ".json"],
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.js"],
    include: ["src/__tests__/**/*.test.{js,jsx}"],
    css: false,
    // Cap worker count well under the core count. The jsdom specs are
    // timing-sensitive (real-timer polling + many waitFor calls); running one
    // heavy worker per core starves the event loop and trips the 5s timeout.
    maxWorkers: "50%",
    // These are heavy integration-style component tests (full Ant Design render
    // + async mocks + waitFor) that legitimately take 1-3s each. (Their background
    // polling is now faked at the setInterval level, so they no longer churn on a
    // live interval.) The default 5s timeout leaves no margin, so normal jitter
    // tips them over. Give them ample room — they still complete fast when not
    // contended, so this adds stability without hiding a real hang.
    testTimeout: 15000,
    hookTimeout: 15000,
    // retry is intentionally OFF. The specs that used to flake rendered real
    // components whose background polling fired on real setInterval timers and
    // raced the waitFor assertions under load. Those polls are now neutralised at
    // the source: the affected specs fake setInterval/clearInterval so the poll
    // stays inert (e.g. industry-heatmap's 60s auto-refresh), while leaving
    // setTimeout/raf real so antd motion and waitFor
    // are unchanged. With the timing race removed, the full suite passes
    // deterministically with --retry=0, so we no longer mask fragility with retry —
    // a real regression now fails loudly instead of being silently re-run. The
    // worker cap and timeouts above remain as defence-in-depth for the heavy
    // integration specs, not as flake suppressors.
    retry: 0,
  },
});

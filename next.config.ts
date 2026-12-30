import type { NextConfig } from "next";

// Routes whose server bundles can run the Layerize font worker, including export recovery.
const fontWorkerRoutes = [
  'layerize', 'projects/*/snapshots/*/fonts', 'agent', 'agent/run', 'agent/execution/*',
  'remotion/export', 'remotion/export/*', 'media/materialize', 'video-snapshot/*',
  'cron/remotion-export', 'cron/agent-executions', 'cron/video-poll', 'internal/sandbox-acceptance',
];

const nextConfig: NextConfig = {
  devIndicators: false,
  // Inline a build-time constant so both bundlers can remove the local-only
  // import graph from Sandbox/Lambda deployments. Local Next and CLI workers
  // keep it, as does an explicitly configured Vercel local renderer.
  env: {
    MAKARON_BUNDLE_LOCAL_RENDERER:
      process.env.VERCEL === '1' && process.env.REMOTION_RENDERER?.trim() !== 'local' ? '0' : '1',
  },
  async headers() {
    return [
      {
        source: '/home-hero/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/llms.txt',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cache-Control', value: 'public, max-age=300, s-maxage=3600' },
        ],
      },
      {
        source: '/skill.md',
        headers: [
          { key: 'Content-Type', value: 'text/markdown; charset=utf-8' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cache-Control', value: 'public, max-age=300, s-maxage=3600' },
        ],
      },
      {
        source: '/.well-known/agent-skills/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cache-Control', value: 'public, max-age=300, s-maxage=3600' },
        ],
      },
    ];
  },
  serverExternalPackages: [
    'fontkit', // Fontkit's binary font tables must retain native ESM file URL semantics.
    '@remotion/renderer',
    '@remotion/bundler',
    '@remotion/vercel',
    '@remotion/lambda-client',
    '@vercel/sandbox',
    '@remotion/google-fonts',
  ],
  outputFileTracingExcludes: {
    '*': [
      './ios/**',
      './build/**',
      './test-output/**',
      './docs/meta-swipe-runs/**',
      './makaron-intro/renders/**',
      './home-perf-trace*.json*',
      './trace-editor-load*.json*',
      './tsconfig.tsbuildinfo',
      './.claude/**',
      './.codex/**',
      './.tmp/**',
      './.remotion-bundle/**',
      './.remotion-bundle-local/**',
      './.playwright-cli/**',
      './.playwright-mcp/**',
      './artifacts/**',
      './outputs/**',
      './output/**',
      './screenshots/**',
      './mcp-output/**',
      './tmp/**',
      './testcase/**',
      './testcase old/**',
      './test-results/**',
      './app-store-assets/**',
      './marketing/**',
      './evidence/**',
      './testcases/**',
      './benchmarks/**',
      './makaron-intro/**',
      './docs/**',
      './e2e/**',
    ],
  },
  outputFileTracingIncludes: {
    // Webpack emits a native import("fontkit") but omits its ESM dependency graph
    // from the function trace. Include the locked Node entry, shapers and Unicode data.
    [`/api/{${fontWorkerRoutes.join(',')}}`]: [
      './node_modules/fontkit/package.json',
      './node_modules/fontkit/dist/node/**',
      './node_modules/dfa/{package.json,dist/index.js}',
      './node_modules/restructure/{package.json,index.js,src/**,dist/main.cjs}',
      './node_modules/unicode-properties/{package.json,index.js,data.js,binaryTrie.node.js,data.trie}',
      './node_modules/unicode-trie/{package.json,index.js,swap.js,lib/zlib/node.js}',
    ],
    // Durable video delivery probes and muxes with the deployment OS binary.
    ...Object.fromEntries([
      '/api/agent', '/api/agent/**', '/api/animate', '/api/animate/**', '/api/audio',
      '/api/remotion/export', '/api/remotion/export/**', '/api/cron/remotion-export', '/api/media/materialize',
      '/api/projects/create', '/api/video-snapshot', '/api/video-snapshot/**', '/api/cron/video-poll', '/api/mcp',
    ].map(route => [route, ['./node_modules/ffmpeg-static/**']])),
    // S3 is also loaded by export, materialize, snapshot polling, and cron routes.
    // Keep its checksum runtime in every API bundle, including re-exported handlers.
    '/api/**': [
      './node_modules/@aws-crypto/**',
      './node_modules/@aws-sdk/types/**',
      './node_modules/@smithy/**',
      './node_modules/tslib/**',
    ],
  },
  turbopack: {
    // Keep media class identities together across lazy imports and encoder registration.
    resolveAlias: {
      mediabunny: './node_modules/mediabunny/dist/bundles/mediabunny.mjs',
    },
    rules: {
      "*.md": {
        loaders: ["raw-loader"],
        as: "*.js",
      },
    },
  },
  webpack: (config) => {
    config.module.rules.push({
      test: /\.md$/,
      type: "asset/source",
    });
    return config;
  },
};

export default nextConfig;

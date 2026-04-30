const esbuild = require('esbuild');

esbuild.build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  platform: 'node',
  format: 'cjs',
  target: ['node18'],
  external: ['vscode'],
  sourcemap: false,
  minify: true,
  legalComments: 'none'
}).catch((error) => {
  console.error(error);
  process.exit(1);
});

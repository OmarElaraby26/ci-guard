import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  legalComments: 'none',
  logLevel: 'warning',
};

for (const name of ['guard', 'summary']) {
  await build({
    ...common,
    entryPoints: [`src/actions/${name}/main.js`],
    outfile: `actions/${name}/dist/index.cjs`,
  });
}

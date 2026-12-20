import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  legalComments: 'none',
  logLevel: 'warning',
  metafile: true,
};

// Package directory of a bundled input such as node_modules/@scope/pkg/lib/x.js
function packageDir(input) {
  const marker = 'node_modules/';
  const at = input.lastIndexOf(marker);
  if (at === -1) return null;
  const parts = input.slice(at + marker.length).split('/');
  const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
  return resolve(input.slice(0, at + marker.length), name);
}

// Third-party licence notices for everything that ends up in the bundle.
function licenseText(inputs) {
  const dirs = [...new Set(Object.keys(inputs).map(packageDir).filter(Boolean))].sort();
  const out = ['Third-party notices for the bundled dependencies.\n'];
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const file = readdirSync(dir).find((n) => /^(licen[sc]e|copying)(\.|$)/i.test(n));
    out.push(`${'='.repeat(72)}\n${pkg.name}@${pkg.version} (${typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license)})\n${'='.repeat(72)}`);
    out.push(file ? readFileSync(join(dir, file), 'utf8').trim() : '(no licence file in the package)');
  }
  return `${out.join('\n\n')}\n`;
}

for (const name of ['guard', 'summary']) {
  const result = await build({
    ...common,
    entryPoints: [`src/actions/${name}/main.js`],
    outfile: `actions/${name}/dist/index.cjs`,
  });
  writeFileSync(`actions/${name}/dist/licenses.txt`, licenseText(result.metafile.inputs));
}

// The Claude Code plugin entrypoint. It bundles the shell parser `unbash` (AgDR-0005), so the
// licence notice ships next to it.
const plugin = await build({
  ...common,
  entryPoints: ['src/plugin/main.js'],
  outfile: 'plugin/dist/index.cjs',
});
writeFileSync('plugin/dist/licenses.txt', licenseText(plugin.metafile.inputs));

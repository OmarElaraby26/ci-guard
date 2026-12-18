import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', 'actions/*/dist/**', 'plugin/dist/**', 'coverage/**', '.claude/**', 'examples/**'] },
  js.configs.recommended,
  { languageOptions: { ecmaVersion: 2025, sourceType: 'module', globals: { ...globals.node } } },
];

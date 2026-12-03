import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';

export default [
	js.configs.recommended,
	...svelte.configs.recommended,
	{
		files: ['src/**/*.{js,svelte}', 'vite.config.js', 'eslint.config.js'],
		languageOptions: {
			globals: { ...globals.browser, ...globals.node }
		}
	},
	{
		ignores: [
			'node_modules/',
			'.svelte-kit/',
			'build/',
			'server/',
			'js/',
			'css/',
			'assets/',
			'data/',
			'price_cache/',
			'.vibe-split/',
			'.vibe/',
			'skills/'
		]
	}
];

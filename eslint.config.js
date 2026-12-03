import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';

export default [
	js.configs.recommended,
	...svelte.configs.recommended,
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

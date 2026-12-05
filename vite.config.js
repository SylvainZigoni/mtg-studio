import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			adapter: adapter({
				// SPA : un seul fichier fallback servi pour toutes les routes (app 100 % locale)
				fallback: '200.html',
				precompress: false,
				strict: true
			})
		})
	],
	server: {
		// Dev : le client SvelteKit tourne sur :5173, le serveur Node (source de vérité) sur :3000
		proxy: {
			'/api': 'http://localhost:3000',
			'/assets': 'http://localhost:3000'
		}
	},
	preview: {
		// Preview du build statique (vite preview) : même proxy, sinon /api 404
		proxy: {
			'/api': 'http://localhost:3000',
			'/assets': 'http://localhost:3000'
		}
	}
});

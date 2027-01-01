import {chmodSync, rmSync} from 'node:fs';
import process from 'node:process';
import {parseArgs} from 'node:util';
import * as esbuild from 'esbuild';

const {values} = parseArgs({
	options: {
		production: {
			type: 'boolean',
			short: 'p',
		},
		watch: {
			type: 'boolean',
			short: 'w',
		},
	},
});

if (values.production) {
	rmSync('dist', {recursive: true, force: true});
}

async function runBuild() {
	const entryPoints = [
		'source/cli.ts',
		'source/commands/**/*.tsx',
		// What runs apart from the rest needs a file of its own
		'source/media/photo-worker.ts',
		'source/connectors/telegram/call-worker.ts',
		'source/connectors/whatsapp/worker/main.ts',
	];
	// The demo is only for who works on the app
	if (!values.production) entryPoints.push('source/demo/cli.tsx');

	const buildOptions = {
		entryPoints,
		bundle: true,
		splitting: true,
		platform: 'node',
		format: 'esm',
		outdir: 'dist',
		outbase: 'source',
		minify: values.production,
		// The logs say the class of the errors
		keepNames: true,
		packages: 'external',
		external: ['react-devtools-core'],
	};

	if (values.watch) {
		const ctx = await esbuild.context(buildOptions);
		await ctx.watch();
		console.log('Watching for changes...');
	} else {
		await esbuild.build(buildOptions);
		// npm link points straight to this file on macOS and Linux, even
		// after a production build has replaced the entire output folder.
		if (process.platform !== 'win32') chmodSync('dist/cli.js', 0o755);
		console.log('Build complete!');
	}
}

await runBuild();

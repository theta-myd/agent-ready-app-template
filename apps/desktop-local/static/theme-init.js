(() => {
	try {
		const mode = localStorage.getItem('mode-watcher-mode');
		const dark =
			mode === 'dark' ||
			((mode === null || mode === 'system') &&
				window.matchMedia('(prefers-color-scheme: dark)').matches);
		document.documentElement.classList.toggle('dark', dark);
		const meta = document.querySelector('meta[name="color-scheme"]');
		if (meta) {
			meta.setAttribute('content', mode === 'dark' || mode === 'light' ? mode : 'light dark');
		}
	} catch {
		// Fall back to CSS prefers-color-scheme if storage is unavailable.
	}
})();

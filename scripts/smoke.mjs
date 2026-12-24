// Smoke test for a running copy of the app: register, add a note, read it back,
// open the other pages and log out. Stops with exit code 1 at the first failure.
// Usage: node scripts/smoke.mjs [baseUrl]
const base = process.argv[2] || process.env.BASE_URL || 'http://localhost:4173';
const origin = new URL(base).origin;

const stamp = Date.now();
const username = `smoke_${stamp}`; // 19 characters, the app allows 3 to 20
const password = `smoke-pass-${stamp}`;
const title = `Tea & biscuits ${stamp}`;
const titleInHtml = title.replace('&', '&amp;');
const cookies = new Map();
let current = 'start';

function check(condition, message) {
	if (!condition) throw new Error(message);
}

async function step(name, run) {
	current = name;
	await run();
	console.log(`ok   ${name}`);
}

// One request without following redirects, keeping cookies like a browser would.
// SvelteKit needs Accept text/html on form posts, and Origin for its CSRF check.
async function request(path, form) {
	const headers = { accept: 'text/html' };
	if (cookies.size) {
		headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}
	if (form) headers.origin = origin;

	const response = await fetch(new URL(path, base), {
		method: form ? 'POST' : 'GET',
		headers,
		body: form ? new URLSearchParams(form) : undefined,
		redirect: 'manual',
		signal: AbortSignal.timeout(15000)
	});

	for (const line of response.headers.getSetCookie()) {
		const [pair] = line.split(';');
		const name = pair.slice(0, pair.indexOf('='));
		if (/;\s*max-age=0(;|$)/i.test(line)) cookies.delete(name);
		else cookies.set(name, pair.slice(name.length + 1));
	}

	const location = response.headers.get('location');
	return {
		status: response.status,
		location: location && new URL(location, base).pathname,
		text: await response.text()
	};
}

async function expectStatus(path, status, form) {
	const response = await request(path, form);
	check(response.status === status, `${path} answered ${response.status}, expected ${status}`);
	return response;
}

async function expectRedirect(path, target, form) {
	const response = await expectStatus(path, 302, form);
	check(
		response.location === target,
		`${path} redirected to ${response.location}, expected ${target}`
	);
}

try {
	await step('register redirects to the home page', async () => {
		await expectRedirect('/register', '/', { username, password });
		check(cookies.has('Token'), 'register did not set the Token cookie');
	});

	await step('home page shows the signed-in user', async () => {
		const { text } = await expectStatus('/', 200);
		check(text.includes(`Signed in as ${username}`), 'home page does not show the user');
	});

	await step('create a note with "&" in the title', async () => {
		const { text } = await expectStatus('/?/create', 200, {
			title,
			body: 'Written by the smoke test',
			category_id: ''
		});
		check(text.includes('Note saved.'), 'home page does not say the note was saved');
	});

	await step('home page shows the note', async () => {
		const { text } = await expectStatus('/', 200);
		check(text.includes(titleInHtml), 'note title is missing from the home page');
		check(!text.includes('&amp;amp;'), 'note title is escaped twice on the home page');
	});

	let id;
	await step('/api/notes returns the title as plain text', async () => {
		const { text } = await expectStatus('/api/notes', 200);
		const notes = JSON.parse(text);
		const note = notes.find((item) => item.title === title);
		check(note, `no note titled "${title}" in ${text}`);
		id = note.id;
	});

	await step('single note page and API answer 200', async () => {
		const page = await expectStatus(`/notes/${id}`, 200);
		check(page.text.includes(titleInHtml), 'note page does not show the title');
		const api = await expectStatus(`/api/notes/${id}`, 200);
		check(JSON.parse(api.text).title === title, 'single note API returned a different title');
	});

	await step('about, contact and settings answer 200', async () => {
		for (const path of ['/about', '/contact', '/settings']) await expectStatus(path, 200);
	});

	await step('forgot-password redirects a signed-in user home', async () => {
		await expectRedirect('/forgot-password', '/');
	});

	await step('unknown page answers 404', async () => {
		await expectStatus('/no-such-page', 404);
	});

	await step('logout redirects to the home page', async () => {
		await expectRedirect('/logout', '/', {});
		check(!cookies.has('Token'), 'logout did not clear the Token cookie');
	});

	await step('settings after logout redirects to /login', async () => {
		await expectRedirect('/settings', '/login');
	});

	await step('forgot-password answers 200 when signed out', async () => {
		await expectStatus('/forgot-password', 200);
	});

	console.log('Smoke test passed');
} catch (error) {
	const reason = error.cause?.code ? `${error.message} (${error.cause.code})` : error.message;
	console.error(`FAIL ${current}: ${reason} [${base}]`);
	process.exit(1);
}

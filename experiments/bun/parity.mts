import assert from 'node:assert/strict';

const app = new URL(process.env.NEXT_PUBLIC_SITE_URL!);
const native = new URL(process.env.NATIVE_URL!);
for (const url of [app, native]) {
  assert.equal(url.hostname, '127.0.0.1');
  assert.notEqual(url.port, '3000');
}
const login = await fetch(new URL('/login', app));
assert.equal(login.status, 200);
const css = (await login.text()).match(/\/_next\/static\/[^"]+\.css/);
assert.ok(css);
assert.equal((await fetch(new URL(css[0], app))).status, 200);
assert.equal(
  (await fetch(new URL('/dashboard', app), { redirect: 'manual' })).status,
  307
);

async function compare(path: string, cookie = '') {
  const responses = await Promise.all(
    [app, native].map(async (base) => {
      const res = await fetch(new URL(path, base), {
        headers: { cookie },
        redirect: 'manual',
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
      return res.json();
    })
  );
  assert.deepEqual(responses[0], responses[1]);
  return responses[0];
}

await compare('/api/health');
const path = '/api/auth/session';
assert.deepEqual(await compare(path), { user: null });
const signup = await fetch(new URL('/api/auth/signup', app), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    email: 'native@example.test',
    fullName: 'Native test',
    password: crypto.randomUUID(),
  }),
});
assert.equal(signup.status, 201);
const cookie = signup.headers.get('set-cookie')?.split(';')[0];
assert.ok(cookie);
assert.equal((await compare(path, cookie)).user.email, 'native@example.test');
assert.deepEqual(await compare(path, cookie + 'x'), { user: null });
const logout = await fetch(new URL('/api/auth/logout', app), {
  method: 'POST',
  headers: { cookie },
});
assert.equal(logout.status, 200);
assert.deepEqual(await compare(path, cookie), { user: null });
console.log(
  'Passed: login CSS, dashboard redirect, database health, anonymous, signed, invalid and revoked sessions.'
);

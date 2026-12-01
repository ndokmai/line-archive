import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedOrigin, equal, secret, digest } from '../src/security.js';
test('rejects cross-site origins and DNS rebinding',()=>{
 assert.ok(allowedOrigin('http://localhost:8787','localhost:8787'));
 assert.ok(allowedOrigin('http://127.0.0.1:8787','127.0.0.1:8787'));
 for(const origin of [undefined,'null','https://evil.example','http://localhost:8787.evil.example'])assert.equal(allowedOrigin(origin,'localhost:8787'),false);
 assert.equal(allowedOrigin('http://evil.example','evil.example'),false);
});
test('opaque credentials are random and comparison rejects wrong lengths',()=>{
 const a=secret();assert.equal(a.length,64);assert.notEqual(a,secret());assert.ok(equal(a,a));assert.equal(equal(a,''),false);assert.equal(equal(a,secret()),false);assert.notEqual(a,digest(a));
});

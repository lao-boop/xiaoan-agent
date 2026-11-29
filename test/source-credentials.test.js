import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('tracked source files contain no embedded provider credentials', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  const signature = /\b(?:r8_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,})\b/;
  for (const filename of tracked.filter(name => /\.(?:js|mjs|py|json|md|yml|html|bat|example)$/.test(name))) {
    assert.ok(!signature.test(readFileSync(filename, 'utf8')), 'Credential found in ' + filename);
  }
});

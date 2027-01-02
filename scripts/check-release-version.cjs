const assert = require('node:assert/strict');
const {
  availableRelease,
  sameReleaseVersion,
  normalizeReleaseVersion,
  r2ReleaseTag,
  r2ReleaseBaseUrl,
  extractDownloadPageVersion,
} = require('../src/native/app-update');

const ordered = ['1.7', '1.8', '1.9', '1.71', '1.74', '1.75', '1.75.1', '1.76', '1.99', '1.100', '2.0', '2.9', '3.0', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '4.0', '4.1', '4.2', '4.3', '4.4', '4.5', '4.6', '4.7', '4.8', '4.9', '5.0', '5.1', '5.2', '5.3', '5.4', '5.5', '5.6', '5.7', '5.8', '5.9', '6.0', '6.1', '6.2', '6.3', '6.4', '6.5', '6.6', '6.7', '6.8', '6.9', '7.0', '7.1', '7.2', '7.3', '7.4', '7.5', '7.6', '7.7', '7.8', '7.9', '8.0', '8.1', '8.2', '8.3', '8.4', '8.5', '8.6', '8.7', '8.8', '8.9', '9.0', '9.1', '9.2', '9.3', '9.4', '9.5', '9.6', '9.7', '9.8', '9.9', '9.9.1', '9.9.2', '9.9.3', '9.9.4', '9.9.5', '9.9.6', '9.9.7', '9.9.8', '9.9.9', '10.0', '10.0.1', '10.0.2', '10.0.3', '10.0.4', '10.0.5', '10.0.6', '10.0.7', '10.0.8', '10.0.9', '10.1', '10.2', '10.2.1', '10.2.2', '10.2.3', '10.2.4', '10.2.5', '10.2.6', '10.2.7', '10.2.8', '10.2.9', '10.3', '10.4', '10.4.1', '10.4.2', '10.4.3', '10.4.4', '10.4.5', '10.4.6', '10.4.7', '10.4.8', '10.4.9', '10.5', '10.5.1', '10.5.2', '10.5.3', '10.5.4', '10.5.5', '10.5.6', '10.5.7', '10.5.8', '10.5.9', '10.6', '10.6.1', '10.6.2', '10.6.3', '10.6.4', '10.6.5', '10.6.6', '10.6.7', '10.6.8', '10.6.9', '10.7', '10.7.1', '10.7.2', '10.7.3', '10.7.4', '10.7.5', '10.7.6', '10.7.7', '10.7.8', '10.7.9', '10.8.0', '10.8.1'];
let checks = 0;
for (let current = 0; current < ordered.length; current++) {
  for (let next = 0; next < ordered.length; next++) {
    const release = availableRelease({ tag_name: `v${ordered[next]}` }, ordered[current]);
    assert.equal(release?.version || null, next > current ? ordered[next] : null,
      `${ordered[current]} to ${ordered[next]}`);
    checks++;
  }
}
for (const tag of ['v1.75', '1.75', 'v1.75.0', '1.75.0']) {
  assert.equal(availableRelease({ tag_name: tag }, '1.75.0'), null);
}
for (const tag of ['v1.76-beta.1', 'v1.76.0-beta.1', 'garbage', '1.76.0.1', '1.9007199254740992']) {
  assert.equal(availableRelease({ tag_name: tag }, '1.75.0'), null);
}
for (const flags of [{ prerelease: true }, { draft: true }]) {
  assert.equal(availableRelease({ tag_name: 'v2.0', ...flags }, '1.75.0'), null);
}
const pkg = require('../package.json');
const lock = require('../package-lock.json');
assert.equal(pkg.version, '10.8.1', 'Current source release target must be 10.8.1');
const effectiveBuildVersion = pkg.build.buildVersion ?? pkg.version;
assert.equal(
  effectiveBuildVersion,
  pkg.version,
  `Desktop buildVersion (${effectiveBuildVersion}) must match package version (${pkg.version}) so CFBundleVersion does not collide with the next release`,
);
assert.equal(lock.version, pkg.version, 'Lockfile version must match the release');
assert.equal(lock.packages[''].version, pkg.version, 'Lockfile root package must match the release');
assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'Release versions must be valid three-part semver');
const publicVersion = pkg.version;
assert.equal(availableRelease({ tag_name: 'v2.0' }, '1.80.0').version, '2.0');
assert.equal(availableRelease({ tag_name: 'v2.0' }, '2.0.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.1' }, '3.0.0').version, '3.1');
assert.equal(availableRelease({ tag_name: 'v3.1' }, '3.1.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.2' }, '3.1.0').version, '3.2');
assert.equal(availableRelease({ tag_name: 'v3.2' }, '3.2.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.3' }, '3.2.0').version, '3.3');
assert.equal(availableRelease({ tag_name: 'v3.3' }, '3.3.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.4' }, '3.3.0').version, '3.4');
assert.equal(availableRelease({ tag_name: 'v3.4' }, '3.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.5' }, '3.4.0').version, '3.5');
assert.equal(availableRelease({ tag_name: 'v3.5' }, '3.5.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.6' }, '3.5.0').version, '3.6');
assert.equal(availableRelease({ tag_name: 'v3.6' }, '3.6.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.7' }, '3.6.0').version, '3.7');
assert.equal(availableRelease({ tag_name: 'v3.7' }, '3.7.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.8' }, '3.7.0').version, '3.8');
assert.equal(availableRelease({ tag_name: 'v3.8' }, '3.8.0'), null);
assert.equal(availableRelease({ tag_name: 'v3.9' }, '3.8.0').version, '3.9');
assert.equal(availableRelease({ tag_name: 'v3.9' }, '3.9.0'), null);
assert.equal(availableRelease({ tag_name: 'v4.0' }, '3.9.0').version, '4.0');
assert.equal(availableRelease({ tag_name: 'v4.1' }, '4.0.0').version, '4.1');
assert.equal(availableRelease({ tag_name: 'v4.2' }, '4.1.0').version, '4.2');
assert.equal(availableRelease({ tag_name: 'v4.3' }, '4.2.0').version, '4.3');
assert.equal(availableRelease({ tag_name: 'v4.4' }, '4.3.0').version, '4.4');
assert.equal(availableRelease({ tag_name: 'v4.5' }, '4.4.0').version, '4.5');
assert.equal(availableRelease({ tag_name: 'v4.6' }, '4.5.0').version, '4.6');
assert.equal(availableRelease({ tag_name: 'v4.7' }, '4.6.0').version, '4.7');
assert.equal(availableRelease({ tag_name: 'v4.8' }, '4.7.0').version, '4.8');
assert.equal(availableRelease({ tag_name: 'v4.9' }, '4.8.0').version, '4.9');
assert.equal(availableRelease({ tag_name: 'v5.0' }, '4.9.0').version, '5.0');
assert.equal(availableRelease({ tag_name: 'v5.1' }, '5.0.0').version, '5.1');
assert.equal(availableRelease({ tag_name: 'v5.2' }, '5.1.0').version, '5.2');
assert.equal(availableRelease({ tag_name: 'v5.3' }, '5.2.0').version, '5.3');
for (const current of ['5.3', '5.3.0']) {
  for (const tag of ['v5.3', '5.3', 'v5.3.0', '5.3.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.2', '5.2.0']) {
  for (const tag of ['v5.2', '5.2', 'v5.2.0', '5.2.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.1', '5.1.0']) {
  for (const tag of ['v5.1', '5.1', 'v5.1.0', '5.1.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const current of ['5.0', '5.0.0']) {
  for (const tag of ['v5.0', '5.0', 'v5.0.0', '5.0.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
for (const artifact of [pkg.build.artifactName, pkg.build.portable.artifactName, pkg.build.nsis.artifactName, pkg.build.linux.artifactName]) {
  assert(artifact.includes(`-${publicVersion}-`), 'Download filenames must contain the full three-part release version');
  assert(!artifact.includes('${version}'), 'Raw template placeholders must not leak into download filenames');
}

assert.equal(availableRelease({ tag_name: 'v5.4' }, '5.3.0').version, '5.4');
assert.equal(availableRelease({ tag_name: 'v5.4' }, '5.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v5.5' }, '5.4.0').version, '5.5');
assert.equal(availableRelease({ tag_name: 'v5.5' }, '5.5.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.6' }, '5.5.0').version, '5.6');
assert.equal(availableRelease({ tag_name: 'v5.6' }, '5.6.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.7' }, '5.6.0').version, '5.7');
assert.equal(availableRelease({ tag_name: 'v5.7' }, '5.7.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.8' }, '5.7.0').version, '5.8');
assert.equal(availableRelease({ tag_name: 'v5.8' }, '5.8.0'), null);

assert.equal(availableRelease({ tag_name: 'v5.9' }, '5.8.0').version, '5.9');
for (const current of ['5.9', '5.9.0']) {
  for (const tag of ['v5.9', '5.9', 'v5.9.0', '5.9.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
assert.equal(availableRelease({ tag_name: 'v6.0' }, '5.9.0').version, '6.0');
assert.equal(availableRelease({ tag_name: 'v6.3' }, '6.2.0').version, '6.3');
assert.equal(availableRelease({ tag_name: 'v6.3' }, '6.3.0'), null);

for (const current of ['6.0', '6.0.0']) for (const tag of ['v6.0', '6.0', 'v6.0.0', '6.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v6.1' }, '6.0.0').version, '6.1');
for (const current of ['6.1', '6.1.0']) for (const tag of ['v6.1', '6.1', 'v6.1.0', '6.1.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v6.2' }, '6.1.0').version, '6.2');
for (const current of ['6.2', '6.2.0']) for (const tag of ['v6.2', '6.2', 'v6.2.0', '6.2.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v6.4' }, '6.3.0').version, '6.4');
assert.equal(availableRelease({ tag_name: 'v6.4' }, '6.4.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.5' }, '6.4.0').version, '6.5');
assert.equal(availableRelease({ tag_name: 'v6.5' }, '6.5.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.6' }, '6.5.0').version, '6.6');
assert.equal(availableRelease({ tag_name: 'v6.6' }, '6.6.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.7' }, '6.6.0').version, '6.7');
assert.equal(availableRelease({ tag_name: 'v6.7' }, '6.7.0'), null);

assert.equal(availableRelease({ tag_name: 'v6.8' }, '6.7.0').version, '6.8');
for (const current of ['6.8', '6.8.0']) {
  for (const tag of ['v6.8', '6.8', 'v6.8.0', '6.8.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null);
  }
}

assert.equal(availableRelease({ tag_name: 'v6.9' }, '6.8.0').version, '6.9');
for (const current of ['6.9', '6.9.0']) for (const tag of ['v6.9', '6.9', 'v6.9.0', '6.9.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v7.0' }, '6.9.0').version, '7.0');
for (const current of ['7.0', '7.0.0']) for (const tag of ['v7.0', '7.0', 'v7.0.0', '7.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);

assert.equal(availableRelease({ tag_name: 'v7.5' }, '7.4.0').version, '7.5');
for (const current of ['7.5', '7.5.0']) for (const tag of ['v7.5', '7.5', 'v7.5.0', '7.5.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.6' }, '7.5.0').version, '7.6');
for (const current of ['7.6', '7.6.0']) for (const tag of ['v7.6', '7.6', 'v7.6.0', '7.6.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.7' }, '7.6.0').version, '7.7');
for (const current of ['7.7', '7.7.0']) for (const tag of ['v7.7', '7.7', 'v7.7.0', '7.7.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.8' }, '7.7.0').version, '7.8');
for (const current of ['7.8', '7.8.0']) for (const tag of ['v7.8', '7.8', 'v7.8.0', '7.8.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v7.9' }, '7.8.0').version, '7.9');
for (const current of ['7.9', '7.9.0']) for (const tag of ['v7.9', '7.9', 'v7.9.0', '7.9.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.0' }, '7.9.0').version, '8.0');
for (const current of ['8.0', '8.0.0']) for (const tag of ['v8.0', '8.0', 'v8.0.0', '8.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.1' }, '8.0.0').version, '8.1');
for (const current of ['8.1', '8.1.0']) for (const tag of ['v8.1', '8.1', 'v8.1.0', '8.1.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.2' }, '8.1.0').version, '8.2');
for (const current of ['8.2', '8.2.0']) for (const tag of ['v8.2', '8.2', 'v8.2.0', '8.2.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.3' }, '8.2.0').version, '8.3');
for (const current of ['8.3', '8.3.0']) for (const tag of ['v8.3', '8.3', 'v8.3.0', '8.3.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.4' }, '8.3.0').version, '8.4');
for (const current of ['8.4', '8.4.0']) for (const tag of ['v8.4', '8.4', 'v8.4.0', '8.4.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.5' }, '8.4.0').version, '8.5');
for (const current of ['8.5', '8.5.0']) for (const tag of ['v8.5', '8.5', 'v8.5.0', '8.5.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.6' }, '8.5.0').version, '8.6');
for (const current of ['8.6', '8.6.0']) for (const tag of ['v8.6', '8.6', 'v8.6.0', '8.6.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.7' }, '8.6.0').version, '8.7');
for (const current of ['8.7', '8.7.0']) for (const tag of ['v8.7', '8.7', 'v8.7.0', '8.7.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.8' }, '8.7.0').version, '8.8');
for (const current of ['8.8', '8.8.0']) for (const tag of ['v8.8', '8.8', 'v8.8.0', '8.8.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v8.9' }, '8.8.0').version, '8.9');
for (const current of ['8.9', '8.9.0']) for (const tag of ['v8.9', '8.9', 'v8.9.0', '8.9.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.0' }, '8.9.0').version, '9.0');
for (const current of ['9.0', '9.0.0']) for (const tag of ['v9.0', '9.0', 'v9.0.0', '9.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.1' }, '9.0.0').version, '9.1');
for (const current of ['9.1', '9.1.0']) for (const tag of ['v9.1', '9.1', 'v9.1.0', '9.1.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.2' }, '9.1.0').version, '9.2');
for (const current of ['9.2', '9.2.0']) for (const tag of ['v9.2', '9.2', 'v9.2.0', '9.2.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.3' }, '9.2.0').version, '9.3');
for (const current of ['9.3', '9.3.0']) for (const tag of ['v9.3', '9.3', 'v9.3.0', '9.3.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.4' }, '9.3.0').version, '9.4');
for (const current of ['9.4', '9.4.0']) for (const tag of ['v9.4', '9.4', 'v9.4.0', '9.4.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.5' }, '9.4.0').version, '9.5');
for (const current of ['9.5', '9.5.0']) for (const tag of ['v9.5', '9.5', 'v9.5.0', '9.5.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.6' }, '9.5.0').version, '9.6');
for (const current of ['9.6', '9.6.0']) for (const tag of ['v9.6', '9.6', 'v9.6.0', '9.6.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.7' }, '9.6.0').version, '9.7');
for (const current of ['9.7', '9.7.0']) for (const tag of ['v9.7', '9.7', 'v9.7.0', '9.7.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.8' }, '9.7.0').version, '9.8');
for (const current of ['9.8', '9.8.0']) for (const tag of ['v9.8', '9.8', 'v9.8.0', '9.8.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.9' }, '9.8.0').version, '9.9');
for (const current of ['9.9', '9.9.0']) for (const tag of ['v9.9', '9.9', 'v9.9.0', '9.9.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v9.9.1' }, '9.9.0').version, '9.9.1');
assert.equal(availableRelease({ tag_name: 'v9.9.1' }, '9.9').version, '9.9.1');
for (const tag of ['v9.9.1', '9.9.1']) assert.equal(availableRelease({ tag_name: tag }, '9.9.1'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.2' }, '9.9.1').version, '9.9.2');
for (const tag of ['v9.9.2', '9.9.2']) assert.equal(availableRelease({ tag_name: tag }, '9.9.2'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.3' }, '9.9.2').version, '9.9.3');
for (const tag of ['v9.9.3', '9.9.3']) assert.equal(availableRelease({ tag_name: tag }, '9.9.3'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.4' }, '9.9.3').version, '9.9.4');
for (const tag of ['v9.9.4', '9.9.4']) assert.equal(availableRelease({ tag_name: tag }, '9.9.4'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.5' }, '9.9.4').version, '9.9.5');
for (const tag of ['v9.9.5', '9.9.5']) assert.equal(availableRelease({ tag_name: tag }, '9.9.5'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.6' }, '9.9.5').version, '9.9.6');
for (const tag of ['v9.9.6', '9.9.6']) assert.equal(availableRelease({ tag_name: tag }, '9.9.6'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.7' }, '9.9.6').version, '9.9.7');
for (const tag of ['v9.9.7', '9.9.7']) assert.equal(availableRelease({ tag_name: tag }, '9.9.7'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.8' }, '9.9.7').version, '9.9.8');
for (const tag of ['v9.9.8', '9.9.8']) assert.equal(availableRelease({ tag_name: tag }, '9.9.8'), null);
assert.equal(availableRelease({ tag_name: 'v9.9.9' }, '9.9.8').version, '9.9.9');
for (const tag of ['v9.9.9', '9.9.9']) assert.equal(availableRelease({ tag_name: tag }, '9.9.9'), null);
assert.equal(availableRelease({ tag_name: 'v10.0' }, '9.9.9').version, '10.0');
for (const current of ['10.0', '10.0.0']) for (const tag of ['v10.0', '10.0', 'v10.0.0', '10.0.0']) assert.equal(availableRelease({ tag_name: tag }, current), null);
assert.equal(availableRelease({ tag_name: 'v10.0.1' }, '10.0.0').version, '10.0.1');
assert.equal(availableRelease({ tag_name: 'v10.0.1' }, '10.0').version, '10.0.1');
for (const tag of ['v10.0.1', '10.0.1']) assert.equal(availableRelease({ tag_name: tag }, '10.0.1'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.2' }, '10.0.1').version, '10.0.2');
for (const tag of ['v10.0.2', '10.0.2']) assert.equal(availableRelease({ tag_name: tag }, '10.0.2'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.3' }, '10.0.2').version, '10.0.3');
for (const tag of ['v10.0.3', '10.0.3']) assert.equal(availableRelease({ tag_name: tag }, '10.0.3'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.4' }, '10.0.3').version, '10.0.4');
for (const tag of ['v10.0.4', '10.0.4']) assert.equal(availableRelease({ tag_name: tag }, '10.0.4'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.5' }, '10.0.4').version, '10.0.5');
for (const tag of ['v10.0.5', '10.0.5']) assert.equal(availableRelease({ tag_name: tag }, '10.0.5'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.6' }, '10.0.5').version, '10.0.6');
for (const tag of ['v10.0.6', '10.0.6']) assert.equal(availableRelease({ tag_name: tag }, '10.0.6'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.7' }, '10.0.6').version, '10.0.7');
for (const tag of ['v10.0.7', '10.0.7']) assert.equal(availableRelease({ tag_name: tag }, '10.0.7'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.8' }, '10.0.7').version, '10.0.8');
for (const tag of ['v10.0.8', '10.0.8']) assert.equal(availableRelease({ tag_name: tag }, '10.0.8'), null);
assert.equal(availableRelease({ tag_name: 'v10.0.9' }, '10.0.8').version, '10.0.9');
for (const tag of ['v10.0.9', '10.0.9']) assert.equal(availableRelease({ tag_name: tag }, '10.0.9'), null);
assert.equal(availableRelease({ tag_name: 'v10.1' }, '10.0.9').version, '10.1');
for (const tag of ['v10.1', '10.1', 'v10.1.0', '10.1.0']) assert.equal(availableRelease({ tag_name: tag }, '10.1.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.2' }, '10.1.0').version, '10.2');
for (const tag of ['v10.2', '10.2', 'v10.2.0', '10.2.0']) assert.equal(availableRelease({ tag_name: tag }, '10.2.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.1' }, '10.2.0').version, '10.2.1');
assert.equal(availableRelease({ tag_name: 'v10.2.1' }, '10.2').version, '10.2.1');
for (const tag of ['v10.2.1', '10.2.1']) assert.equal(availableRelease({ tag_name: tag }, '10.2.1'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.2' }, '10.2.1').version, '10.2.2');
for (const tag of ['v10.2.2', '10.2.2']) assert.equal(availableRelease({ tag_name: tag }, '10.2.2'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.3' }, '10.2.2').version, '10.2.3');
for (const tag of ['v10.2.3', '10.2.3']) assert.equal(availableRelease({ tag_name: tag }, '10.2.3'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.4' }, '10.2.3').version, '10.2.4');
for (const tag of ['v10.2.4', '10.2.4']) assert.equal(availableRelease({ tag_name: tag }, '10.2.4'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.5' }, '10.2.4').version, '10.2.5');
for (const tag of ['v10.2.5', '10.2.5']) assert.equal(availableRelease({ tag_name: tag }, '10.2.5'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.6' }, '10.2.5').version, '10.2.6');
for (const tag of ['v10.2.6', '10.2.6']) assert.equal(availableRelease({ tag_name: tag }, '10.2.6'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.7' }, '10.2.6').version, '10.2.7');
for (const tag of ['v10.2.7', '10.2.7']) assert.equal(availableRelease({ tag_name: tag }, '10.2.7'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.8' }, '10.2.7').version, '10.2.8');
for (const tag of ['v10.2.8', '10.2.8']) assert.equal(availableRelease({ tag_name: tag }, '10.2.8'), null);
assert.equal(availableRelease({ tag_name: 'v10.2.9' }, '10.2.8').version, '10.2.9');
for (const tag of ['v10.2.9', '10.2.9']) assert.equal(availableRelease({ tag_name: tag }, '10.2.9'), null);
assert.equal(availableRelease({ tag_name: 'v10.3' }, '10.2.9').version, '10.3');
for (const tag of ['v10.3', '10.3', 'v10.3.0', '10.3.0']) assert.equal(availableRelease({ tag_name: tag }, '10.3.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.4' }, '10.3.0').version, '10.4');
assert.equal(availableRelease({ tag_name: 'v10.4' }, '10.3').version, '10.4');
for (const tag of ['v10.4', '10.4', 'v10.4.0', '10.4.0']) assert.equal(availableRelease({ tag_name: tag }, '10.4.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.1' }, '10.4.0').version, '10.4.1');
assert.equal(availableRelease({ tag_name: 'v10.4.1' }, '10.4').version, '10.4.1');
for (const tag of ['v10.4.1', '10.4.1']) assert.equal(availableRelease({ tag_name: tag }, '10.4.1'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.2' }, '10.4.1').version, '10.4.2');
for (const tag of ['v10.4.2', '10.4.2']) assert.equal(availableRelease({ tag_name: tag }, '10.4.2'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.3' }, '10.4.2').version, '10.4.3');
for (const tag of ['v10.4.3', '10.4.3']) assert.equal(availableRelease({ tag_name: tag }, '10.4.3'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.4' }, '10.4.3').version, '10.4.4');
for (const tag of ['v10.4.4', '10.4.4']) assert.equal(availableRelease({ tag_name: tag }, '10.4.4'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.5' }, '10.4.4').version, '10.4.5');
for (const tag of ['v10.4.5', '10.4.5']) assert.equal(availableRelease({ tag_name: tag }, '10.4.5'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.6' }, '10.4.5').version, '10.4.6');
for (const tag of ['v10.4.6', '10.4.6']) assert.equal(availableRelease({ tag_name: tag }, '10.4.6'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.7' }, '10.4.6').version, '10.4.7');
for (const tag of ['v10.4.7', '10.4.7']) assert.equal(availableRelease({ tag_name: tag }, '10.4.7'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.8' }, '10.4.7').version, '10.4.8');
for (const tag of ['v10.4.8', '10.4.8']) assert.equal(availableRelease({ tag_name: tag }, '10.4.8'), null);
assert.equal(availableRelease({ tag_name: 'v10.4.9' }, '10.4.8').version, '10.4.9');
for (const tag of ['v10.4.9', '10.4.9']) assert.equal(availableRelease({ tag_name: tag }, '10.4.9'), null);
assert.equal(availableRelease({ tag_name: 'v10.5' }, '10.4.9').version, '10.5');
for (const tag of ['v10.5', '10.5', 'v10.5.0', '10.5.0']) assert.equal(availableRelease({ tag_name: tag }, '10.5.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.1' }, '10.5.0').version, '10.5.1');
assert.equal(availableRelease({ tag_name: 'v10.5.1' }, '10.5').version, '10.5.1');
for (const tag of ['v10.5.1', '10.5.1']) assert.equal(availableRelease({ tag_name: tag }, '10.5.1'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.2' }, '10.5.1').version, '10.5.2');
for (const tag of ['v10.5.2', '10.5.2']) assert.equal(availableRelease({ tag_name: tag }, '10.5.2'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.3' }, '10.5.2').version, '10.5.3');
for (const tag of ['v10.5.3', '10.5.3']) assert.equal(availableRelease({ tag_name: tag }, '10.5.3'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.4' }, '10.5.3').version, '10.5.4');
for (const tag of ['v10.5.4', '10.5.4']) assert.equal(availableRelease({ tag_name: tag }, '10.5.4'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.5' }, '10.5.4').version, '10.5.5');
for (const tag of ['v10.5.5', '10.5.5']) assert.equal(availableRelease({ tag_name: tag }, '10.5.5'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.6' }, '10.5.5').version, '10.5.6');
for (const tag of ['v10.5.6', '10.5.6']) assert.equal(availableRelease({ tag_name: tag }, '10.5.6'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.7' }, '10.5.6').version, '10.5.7');
for (const tag of ['v10.5.7', '10.5.7']) assert.equal(availableRelease({ tag_name: tag }, '10.5.7'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.8' }, '10.5.7').version, '10.5.8');
for (const tag of ['v10.5.8', '10.5.8']) assert.equal(availableRelease({ tag_name: tag }, '10.5.8'), null);
assert.equal(availableRelease({ tag_name: 'v10.5.9' }, '10.5.8').version, '10.5.9');
for (const tag of ['v10.5.9', '10.5.9']) assert.equal(availableRelease({ tag_name: tag }, '10.5.9'), null);
assert.equal(availableRelease({ tag_name: 'v10.6' }, '10.5.9').version, '10.6');
for (const tag of ['v10.6', '10.6', 'v10.6.0', '10.6.0']) assert.equal(availableRelease({ tag_name: tag }, '10.6.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.1' }, '10.6.0').version, '10.6.1');
assert.equal(availableRelease({ tag_name: 'v10.6.1' }, '10.6').version, '10.6.1');
for (const tag of ['v10.6.1', '10.6.1']) assert.equal(availableRelease({ tag_name: tag }, '10.6.1'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.2' }, '10.6.1').version, '10.6.2');
for (const tag of ['v10.6.2', '10.6.2']) assert.equal(availableRelease({ tag_name: tag }, '10.6.2'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.3' }, '10.6.2').version, '10.6.3');
for (const tag of ['v10.6.3', '10.6.3']) assert.equal(availableRelease({ tag_name: tag }, '10.6.3'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.4' }, '10.6.3').version, '10.6.4');
for (const tag of ['v10.6.4', '10.6.4']) assert.equal(availableRelease({ tag_name: tag }, '10.6.4'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.5' }, '10.6.4').version, '10.6.5');
for (const tag of ['v10.6.5', '10.6.5']) assert.equal(availableRelease({ tag_name: tag }, '10.6.5'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.6' }, '10.6.5').version, '10.6.6');
for (const tag of ['v10.6.6', '10.6.6']) assert.equal(availableRelease({ tag_name: tag }, '10.6.6'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.7' }, '10.6.6').version, '10.6.7');
for (const tag of ['v10.6.7', '10.6.7']) assert.equal(availableRelease({ tag_name: tag }, '10.6.7'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.8' }, '10.6.7').version, '10.6.8');
for (const tag of ['v10.6.8', '10.6.8']) assert.equal(availableRelease({ tag_name: tag }, '10.6.8'), null);
assert.equal(availableRelease({ tag_name: 'v10.6.9' }, '10.6.8').version, '10.6.9');
for (const tag of ['v10.6.9', '10.6.9']) assert.equal(availableRelease({ tag_name: tag }, '10.6.9'), null);
assert.equal(availableRelease({ tag_name: 'v10.7' }, '10.6.9').version, '10.7');
for (const tag of ['v10.7', '10.7', 'v10.7.0', '10.7.0']) assert.equal(availableRelease({ tag_name: tag }, '10.7.0'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.1' }, '10.7.0').version, '10.7.1');
assert.equal(availableRelease({ tag_name: 'v10.7.1' }, '10.7').version, '10.7.1');
for (const tag of ['v10.7.1', '10.7.1']) assert.equal(availableRelease({ tag_name: tag }, '10.7.1'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.2' }, '10.7.1').version, '10.7.2');
for (const tag of ['v10.7.2', '10.7.2']) assert.equal(availableRelease({ tag_name: tag }, '10.7.2'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.3' }, '10.7.2').version, '10.7.3');
for (const tag of ['v10.7.3', '10.7.3']) assert.equal(availableRelease({ tag_name: tag }, '10.7.3'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.4' }, '10.7.3').version, '10.7.4');
for (const tag of ['v10.7.4', '10.7.4']) assert.equal(availableRelease({ tag_name: tag }, '10.7.4'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.5' }, '10.7.4').version, '10.7.5');
for (const tag of ['v10.7.5', '10.7.5']) assert.equal(availableRelease({ tag_name: tag }, '10.7.5'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.6' }, '10.7.5').version, '10.7.6');
for (const tag of ['v10.7.6', '10.7.6']) assert.equal(availableRelease({ tag_name: tag }, '10.7.6'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.7' }, '10.7.6').version, '10.7.7');
for (const tag of ['v10.7.7', '10.7.7']) assert.equal(availableRelease({ tag_name: tag }, '10.7.7'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.8' }, '10.7.7').version, '10.7.8');
for (const tag of ['v10.7.8', '10.7.8']) assert.equal(availableRelease({ tag_name: tag }, '10.7.8'), null);
assert.equal(availableRelease({ tag_name: 'v10.7.9' }, '10.7.8').version, '10.7.9');
for (const tag of ['v10.7.9', '10.7.9']) assert.equal(availableRelease({ tag_name: tag }, '10.7.9'), null);

// Permanent three-segment version rule (from v10.8.0 onward): never strip trailing .0
assert.equal(availableRelease({ tag_name: 'v10.8.0' }, '10.7.9').version, '10.8.0');
assert.equal(availableRelease({ tag_name: 'v10.8.0' }, '10.7.9').url, 'https://github.com/jackotom/hongguo-drama/releases/tag/v10.8.0');
for (const current of ['10.8', '10.8.0']) {
  for (const tag of ['v10.8', '10.8', 'v10.8.0', '10.8.0']) {
    assert.equal(availableRelease({ tag_name: tag }, current), null, `${current} equals ${tag}`);
  }
}
assert.equal(availableRelease({ tag_name: 'v10.8.1' }, '10.8.0').version, '10.8.1');
for (const tag of ['v10.8.1', '10.8.1']) {
  assert.equal(availableRelease({ tag_name: tag }, '10.8.1'), null, `10.8.1 equals ${tag}`);
}
assert.equal(availableRelease({ tag_name: 'v10.8.2' }, '10.8.1').version, '10.8.2');
assert.equal(r2ReleaseBaseUrl('10.8.1'), 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.8.1/');
assert.equal(availableRelease({ tag_name: 'v10.9.0' }, '10.8.9').version, '10.9.0');
assert.equal(availableRelease({ tag_name: 'v11.0.0' }, '10.9.9').version, '11.0.0');
assert.equal(normalizeReleaseVersion('v10.8.0'), '10.8.0');
assert.equal(normalizeReleaseVersion('10.8.0'), '10.8.0');
assert.equal(normalizeReleaseVersion('11.0.0'), '11.0.0');
assert.equal(r2ReleaseTag('10.8.0'), 'v10.8.0');
assert.equal(r2ReleaseBaseUrl('10.8.0'), 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.8.0/');
assert.deepEqual(extractDownloadPageVersion("<script>var VERSION='10.8.0';</script>"), { tag_name: 'v10.8.0' });
assert.equal(sameReleaseVersion('10.8.0', '10.8.0'), true);
assert.equal(sameReleaseVersion('10.8.0', '10.8'), true);
assert.equal(sameReleaseVersion('10.8.0', '10.8.1'), false);

console.log(`PASS ${checks} version pairs, equivalent versions, invalid versions and unpublished releases (10.8.1 three-part target)`);


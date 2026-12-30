const MINIMUM = [1, 5];

const version = process.versions.bun;
if (!version) {
  console.error(
    `This script needs Bun ${MINIMUM.join('.')} or newer; run it with Bun instead of Node.`
  );
  process.exit(1);
}

const [major, minor] = version.split('.').map(Number);
const isSupported =
  major > MINIMUM[0] || (major === MINIMUM[0] && minor >= MINIMUM[1]);

if (!isSupported) {
  console.error(
    `This script needs Bun ${MINIMUM.join('.')} or newer; found ${version}.`
  );
  process.exit(1);
}

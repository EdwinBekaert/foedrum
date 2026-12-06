// Records the node:test events of a run into the fixtures beside it (README.md): one JSON line per
// event, errors as their fields, paths with /, and the recording's folder as a run in /work/app/.

const FOLDER = '.foedrum/tmp/node-test-events/';
const root = `${process.cwd().replaceAll('\\', '/')}/${FOLDER}`;

const plain = (_key: string, value: unknown): unknown => {
  if (typeof value === 'string')
    return value.replaceAll('\\', '/').replaceAll(root, '/work/app/').replaceAll(FOLDER, '');
  if (!(value instanceof Error)) return value;
  const fields = value as unknown as Record<string, unknown>;
  return Object.fromEntries(
    ['name', 'message', 'code', 'failureType', 'cause'].flatMap((key) =>
      key in fields ? [[key, fields[key]]] : [],
    ),
  );
};

export default async function* (source: AsyncIterable<unknown>): AsyncGenerator<string> {
  for await (const event of source) yield `${JSON.stringify(event, plain)}\n`;
}

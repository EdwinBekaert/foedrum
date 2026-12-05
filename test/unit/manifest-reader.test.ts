// The path and text helpers the manifest readers share (ADR 0317): a file's name, a manifest's text
// without its byte order mark, a path named from a manifest, and whether a path lies in a folder of
// installed or built files. Pure; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fileName,
  fromRoot,
  inBuiltFolder,
  inFolderNamed,
  withoutBom,
} from '../../src/formats/manifest-reader.ts';

const BOM = String.fromCodePoint(0xfeff);

describe('fileName', () => {
  it('is the last segment of a path in git form', () => {
    assert.equal(fileName('src/app/package.json'), 'package.json');
  });

  it('is the path itself when it has no folder', () => {
    assert.equal(fileName('package.json'), 'package.json');
  });

  it('is empty for a path that ends in a slash', () => {
    assert.equal(fileName('src/app/'), '');
  });

  it('splits on forward slashes only: a backslash path is one name', () => {
    assert.equal(fileName(String.raw`src\app\package.json`), String.raw`src\app\package.json`);
  });
});

describe('withoutBom', () => {
  it('drops a byte order mark at the start', () => {
    assert.equal(withoutBom(`${BOM}{"name":"a"}`), '{"name":"a"}');
  });

  it('drops one mark only', () => {
    assert.equal(withoutBom(`${BOM}${BOM}x`), `${BOM}x`);
  });

  it('leaves text without a mark at its start as it is, a mark later included', () => {
    assert.equal(withoutBom('x'), 'x');
    assert.equal(withoutBom(`x${BOM}`), `x${BOM}`);
    assert.equal(withoutBom(''), '');
  });
});

describe('fromRoot', () => {
  it('names a path next to a manifest in a folder from the repository root', () => {
    assert.equal(fromRoot('src/app/app.csproj', 'Program.cs'), 'src/app/Program.cs');
  });

  it('names a path of a manifest at the root as it is', () => {
    assert.equal(fromRoot('package.json', 'packages/a'), 'packages/a');
  });

  it('follows .. and . segments', () => {
    assert.equal(fromRoot('src/app/app.csproj', '../lib/lib.csproj'), 'src/lib/lib.csproj');
    assert.equal(fromRoot('src/app/app.csproj', './lib/lib.csproj'), 'src/app/lib/lib.csproj');
  });

  it('turns the backslashes of a Windows path into slashes', () => {
    assert.equal(
      fromRoot('src/app/app.csproj', String.raw`..\lib\lib.csproj`),
      'src/lib/lib.csproj',
    );
  });

  it('keeps a path that climbs above the root, for the caller to see it leaves the repository', () => {
    assert.equal(fromRoot('app.csproj', '../outside/x.csproj'), '../outside/x.csproj');
    assert.equal(fromRoot('src/app.csproj', '../../outside/x.csproj'), '../outside/x.csproj');
  });
});

describe('inFolderNamed', () => {
  it('is true for a path under a folder of one of the names, at any depth', () => {
    assert.ok(inFolderNamed('migrations/001.sql', ['migrations']));
    assert.ok(inFolderNamed('db/migrations/001.sql', ['migrations']));
    assert.ok(inFolderNamed('db/migrations/old/001.sql', ['migrations']));
  });

  it('compares a folder lower-cased with the names given', () => {
    assert.ok(inFolderNamed('db/Migrations/001.sql', ['migrations']));
    assert.ok(!inFolderNamed('db/migrations/001.sql', ['Migrations']));
  });

  it('is true when any of the names matches', () => {
    assert.ok(inFolderNamed('a/obj/x', ['bin', 'obj']));
  });

  it('is false for the file itself with a name in the list', () => {
    assert.ok(!inFolderNamed('db/migrations', ['migrations']));
  });

  it('is false for a folder that only contains the name', () => {
    assert.ok(!inFolderNamed('db/migrations2/001.sql', ['migrations']));
    assert.ok(!inFolderNamed('db/my-migrations/001.sql', ['migrations']));
  });

  it('is false for a path with no folder, and for no names', () => {
    assert.ok(!inFolderNamed('001.sql', ['migrations']));
    assert.ok(!inFolderNamed('db/migrations/001.sql', []));
  });

  it('splits on forward slashes only', () => {
    assert.ok(!inFolderNamed(String.raw`db\migrations\001.sql`, ['migrations']));
  });
});

describe('inBuiltFolder', () => {
  it('is true under node_modules, bin or obj, at any depth', () => {
    assert.ok(inBuiltFolder('node_modules/left-pad/package.json'));
    assert.ok(inBuiltFolder('web/node_modules/left-pad/package.json'));
    assert.ok(inBuiltFolder('src/app/bin/Debug/app.deps.json'));
    assert.ok(inBuiltFolder('src/app/obj/project.assets.json'));
  });

  it('is true whatever the case of the folder', () => {
    assert.ok(inBuiltFolder('src/app/Bin/app.deps.json'));
    assert.ok(inBuiltFolder('src/app/OBJ/project.assets.json'));
    assert.ok(inBuiltFolder('Node_Modules/x/package.json'));
  });

  it('is false for a source path, and for a file or folder that only starts with a name', () => {
    assert.ok(!inBuiltFolder('package.json'));
    assert.ok(!inBuiltFolder('src/app/app.csproj'));
    assert.ok(!inBuiltFolder('src/binary/app.csproj'));
    assert.ok(!inBuiltFolder('src/objects/app.csproj'));
    assert.ok(!inBuiltFolder('src/node_modules_backup/package.json'));
  });

  it('is false for a file named like a built folder', () => {
    assert.ok(!inBuiltFolder('src/bin'));
    assert.ok(!inBuiltFolder('obj'));
  });
});
